/**
 * setup-mail.ps1: the one, re-runnable script that prepares Microsoft 365 for Halley.
 * The admin wizard serves a copy prefilled with this church's values; scripts/setup-mail.ps1 in
 * the repo is the same script with empty defaults (a test keeps them in sync).
 */

export interface SetupScriptParams {
  mailbox?: string;
  displayName?: string;
  appName?: string;
  canaryMailbox?: string;
  certificatePath?: string;
}

function psString(v: string | undefined): string {
  return `'${(v ?? '').replace(/'/g, "''")}'`;
}

export function renderSetupScript(p: SetupScriptParams = {}): string {
  return `<#
.SYNOPSIS
  Prepares Microsoft 365 so Halley can read and send mail for ONE shared mailbox, and nothing else.

.DESCRIPTION
  Safe to run again at any time: every step checks what already exists and only adds what is
  missing. Rerun it after any tenant change; it re-verifies that Halley's access is still limited
  to its own mailbox.

  What it does:
    1. Creates the shared mailbox (no license needed) if it does not exist.
    2. Creates the Entra app registration "${p.appName ?? 'Halley Mail'}" if it does not exist.
    3. Uploads Halley's certificate (.cer downloaded from Admin -> Email) to that app. Existing
       certificates are kept, so the old one keeps working until Halley activates the new one.
    4. Grants Mail.ReadWrite and Mail.Send ONLY on that one mailbox, using Exchange RBAC for
       Applications scoped by the mailbox's directory object id (stable across renames).
    5. Checks the app has NO tenant-wide Mail.* permissions in Entra (they would add up with the
       scoped grant and expose every mailbox).
    6. Proves the scope: access to the Halley mailbox is allowed, access to the canary mailbox is
       denied.
    7. Turns on RejectDirectSend so nobody can deliver unauthenticated mail that claims to come
       from your own domains.
    8. Reports who has Full Access to the Halley mailbox and any inbox rules (recommended: none),
       and prints a checklist for the settings this script does not change.

  Requires: PowerShell 7+, an account that is a Global Administrator (or Exchange Administrator
  plus Application Administrator).

.EXAMPLE
  ./setup-mail.ps1 -Mailbox halley@church.org -CanaryMailbox office@church.org -CertificatePath ./halley-mail.cer
#>
[CmdletBinding()]
param(
  [string]$Mailbox = ${psString(p.mailbox)},
  [string]$DisplayName = ${psString(p.displayName ?? 'Halley')},
  [string]$AppName = ${psString(p.appName ?? 'Halley Mail')},
  [string]$CanaryMailbox = ${psString(p.canaryMailbox)},
  [string]$CertificatePath = ${psString(p.certificatePath ?? './halley-mail.cer')},
  [switch]$SkipRejectDirectSend,
  [switch]$Yes
)

$ErrorActionPreference = 'Stop'
$ScopeName = 'Halley mailbox only'
$GraphAppId = '00000003-0000-0000-c000-000000000000'
$results = [System.Collections.Generic.List[object]]::new()
function Step($name, $status, $detail) {
  $results.Add([pscustomobject]@{ Step = $name; Status = $status; Detail = $detail })
  $color = @{ OK = 'Green'; CHANGED = 'Cyan'; WARN = 'Yellow'; FAIL = 'Red' }[$status]
  Write-Host ("[{0}] {1}: {2}" -f $status, $name, $detail) -ForegroundColor $color
}
function Confirm-Step($question) {
  if ($Yes) { return $true }
  return (Read-Host "$question [y/N]") -match '^(y|yes)$'
}

if (-not $Mailbox) { $Mailbox = Read-Host 'Halley mailbox address (e.g. halley@church.org)' }
if (-not $CanaryMailbox) { $CanaryMailbox = Read-Host 'Another mailbox Halley must NOT reach (e.g. office@church.org)' }
$Mailbox = $Mailbox.Trim().ToLowerInvariant()
$CanaryMailbox = $CanaryMailbox.Trim().ToLowerInvariant()

# --- Modules ------------------------------------------------------------------------------------
foreach ($m in @('ExchangeOnlineManagement', 'Microsoft.Graph.Applications', 'Microsoft.Graph.Identity.DirectoryManagement')) {
  if (-not (Get-Module -ListAvailable -Name $m)) {
    if (Confirm-Step "Install PowerShell module $m for the current user?") {
      Install-Module $m -Scope CurrentUser -Force -AllowClobber
    } else { throw "Module $m is required." }
  }
}
Import-Module ExchangeOnlineManagement
Import-Module Microsoft.Graph.Applications
Import-Module Microsoft.Graph.Identity.DirectoryManagement

Connect-MgGraph -Scopes 'Application.ReadWrite.All', 'Directory.Read.All' -NoWelcome
Connect-ExchangeOnline -ShowBanner:$false
$tenantId = (Get-MgContext).TenantId

# --- 1. Shared mailbox --------------------------------------------------------------------------
$mbx = Get-EXOMailbox -Identity $Mailbox -ErrorAction SilentlyContinue
if (-not $mbx) {
  New-Mailbox -Shared -Name $DisplayName -DisplayName $DisplayName -PrimarySmtpAddress $Mailbox | Out-Null
  Start-Sleep -Seconds 10
  $mbx = Get-EXOMailbox -Identity $Mailbox
  Step 'Shared mailbox' 'CHANGED' "Created $Mailbox"
} else {
  Step 'Shared mailbox' 'OK' "$Mailbox exists ($($mbx.RecipientTypeDetails))"
}
$mailboxObjectId = $mbx.ExternalDirectoryObjectId

# --- 2. App registration -------------------------------------------------------------------------
$app = Get-MgApplication -Filter "displayName eq '$($AppName.Replace("'", "''"))'" | Select-Object -First 1
if (-not $app) {
  $app = New-MgApplication -DisplayName $AppName -SignInAudience 'AzureADMyOrg'
  Step 'App registration' 'CHANGED' "Created $AppName ($($app.AppId))"
} else {
  Step 'App registration' 'OK' "$AppName exists ($($app.AppId))"
}
$sp = Get-MgServicePrincipal -Filter "appId eq '$($app.AppId)'" | Select-Object -First 1
if (-not $sp) { $sp = New-MgServicePrincipal -AppId $app.AppId; Step 'Enterprise app' 'CHANGED' 'Created service principal' }

# --- 3. Certificate ------------------------------------------------------------------------------
if (Test-Path $CertificatePath) {
  $bytes = [System.IO.File]::ReadAllBytes((Resolve-Path $CertificatePath))
  $cert = [System.Security.Cryptography.X509Certificates.X509Certificate2]::new($bytes)
  $existing = @($app.KeyCredentials)
  if ($existing | Where-Object { [Convert]::ToBase64String($_.CustomKeyIdentifier) -eq [Convert]::ToBase64String($cert.GetCertHash()) }) {
    Step 'Certificate' 'OK' "Already uploaded (thumbprint $($cert.Thumbprint), expires $($cert.NotAfter.ToString('yyyy-MM-dd')))"
  } else {
    $keys = @($existing | ForEach-Object { @{ Type = $_.Type; Usage = $_.Usage; Key = $_.Key; KeyId = $_.KeyId; DisplayName = $_.DisplayName } })
    $keys += @{ Type = 'AsymmetricX509Cert'; Usage = 'Verify'; Key = $bytes; DisplayName = "Halley $($cert.NotAfter.ToString('yyyy-MM-dd'))" }
    Update-MgApplication -ApplicationId $app.Id -KeyCredentials $keys
    Step 'Certificate' 'CHANGED' "Uploaded thumbprint $($cert.Thumbprint) (expires $($cert.NotAfter.ToString('yyyy-MM-dd'))). Older certificates were kept."
  }
} else {
  Step 'Certificate' 'WARN' "No certificate at $CertificatePath. Download it from Halley (Admin -> Email -> Setup) and rerun."
}

# --- 4. Mailbox-scoped permissions (RBAC for Applications) ---------------------------------------
if (-not (Get-ServicePrincipal -Identity $app.AppId -ErrorAction SilentlyContinue)) {
  New-ServicePrincipal -AppId $app.AppId -ObjectId $sp.Id -DisplayName $AppName | Out-Null
  Step 'Exchange service principal' 'CHANGED' 'Registered the app with Exchange'
}
$filter = "ExternalDirectoryObjectId -eq '$mailboxObjectId'"
$scope = Get-ManagementScope -Identity $ScopeName -ErrorAction SilentlyContinue
if (-not $scope) {
  New-ManagementScope -Name $ScopeName -RecipientRestrictionFilter $filter | Out-Null
  Step 'Management scope' 'CHANGED' "Created '$ScopeName' ($filter)"
} elseif ($scope.RecipientFilter -notmatch [regex]::Escape($mailboxObjectId)) {
  Set-ManagementScope -Identity $ScopeName -RecipientRestrictionFilter $filter
  Step 'Management scope' 'CHANGED' 'Updated the scope to the current mailbox'
} else {
  Step 'Management scope' 'OK' "'$ScopeName' targets the Halley mailbox by object id"
}
foreach ($role in @('Application Mail.ReadWrite', 'Application Mail.Send')) {
  $assigned = Get-ManagementRoleAssignment -Role $role -ErrorAction SilentlyContinue | Where-Object { $_.App -eq $sp.Id -or $_.RoleAssigneeName -eq $sp.Id -or $_.RoleAssignee -eq $sp.Id }
  if (-not $assigned) {
    New-ManagementRoleAssignment -App $app.AppId -Role $role -CustomResourceScope $ScopeName | Out-Null
    Step $role 'CHANGED' 'Granted on the Halley mailbox only'
  } else {
    Step $role 'OK' 'Granted'
  }
}

# --- 5. No tenant-wide Mail permissions in Entra -------------------------------------------------
$graphSp = Get-MgServicePrincipal -Filter "appId eq '$GraphAppId'"
$mailRoleIds = @($graphSp.AppRoles | Where-Object { $_.Value -like 'Mail.*' -or $_.Value -like 'MailboxSettings.*' } | ForEach-Object { $_.Id })
$granted = @(Get-MgServicePrincipalAppRoleAssignment -ServicePrincipalId $sp.Id | Where-Object { $mailRoleIds -contains $_.AppRoleId })
if ($granted.Count -gt 0) {
  Step 'Entra Mail permissions' 'FAIL' 'The app has tenant-wide Mail.* permissions in Entra. Remove them (Entra -> App registrations -> API permissions); they expose every mailbox.'
} else {
  Step 'Entra Mail permissions' 'OK' 'None (access comes only from the mailbox-scoped grant)'
}
$owners = @(Get-MgApplicationOwner -ApplicationId $app.Id)
if ($owners.Count -lt 2) { Step 'App owners' 'WARN' "The app has $($owners.Count) owner(s). Add a second owner so someone else can maintain it." } else { Step 'App owners' 'OK' "$($owners.Count) owners" }

# --- 6. Prove the scope --------------------------------------------------------------------------
Start-Sleep -Seconds 5
$own = Test-ServicePrincipalAuthorization -Identity $app.AppId -Resource $Mailbox | Where-Object { $_.InScope }
$other = Test-ServicePrincipalAuthorization -Identity $app.AppId -Resource $CanaryMailbox | Where-Object { $_.InScope }
if ($own) { Step 'Scope: Halley mailbox' 'OK' 'Allowed' } else { Step 'Scope: Halley mailbox' 'WARN' 'Not yet allowed (changes can take up to 2 hours to apply). Rerun later.' }
if ($other) { Step "Scope: $CanaryMailbox" 'FAIL' 'Halley could reach another mailbox. Do not turn email intake on until this is fixed.' } else { Step "Scope: $CanaryMailbox" 'OK' 'Denied, as it should be' }

# --- 7. RejectDirectSend -------------------------------------------------------------------------
$org = Get-OrganizationConfig
if ($SkipRejectDirectSend) {
  Step 'RejectDirectSend' 'WARN' 'Skipped by request'
} elseif ($org.RejectDirectSend) {
  Step 'RejectDirectSend' 'OK' 'On'
} elseif (Confirm-Step 'Turn on RejectDirectSend? (Blocks unauthenticated mail claiming to be from your domains. Check no scanner or app relies on Direct Send first.)') {
  Set-OrganizationConfig -RejectDirectSend $true
  Step 'RejectDirectSend' 'CHANGED' 'Turned on'
} else {
  Step 'RejectDirectSend' 'WARN' 'Left off'
}

# --- 8. Who else touches the mailbox ---------------------------------------------------------------
$full = @(Get-MailboxPermission -Identity $Mailbox | Where-Object { $_.AccessRights -contains 'FullAccess' -and $_.User -notlike 'NT AUTHORITY*' -and -not $_.IsInherited })
if ($full.Count -gt 0) { Step 'Full Access' 'WARN' ("People with Full Access (they could move mail before Halley sees it): " + (($full | ForEach-Object { $_.User }) -join ', ')) } else { Step 'Full Access' 'OK' 'Nobody' }
$rules = @(Get-InboxRule -Mailbox $Mailbox -ErrorAction SilentlyContinue)
if ($rules.Count -gt 0) { Step 'Inbox rules' 'WARN' ("Inbox rules exist (they can move mail away from Halley): " + (($rules | ForEach-Object { $_.Name }) -join ', ')) } else { Step 'Inbox rules' 'OK' 'None' }

Write-Host ''
Write-Host 'Paste these into Halley (Admin -> Email -> Setup):' -ForegroundColor White
Write-Host "  Tenant ID:          $tenantId"
Write-Host "  App (client) ID:    $($app.AppId)"
Write-Host "  Mailbox:            $Mailbox"
Write-Host "  Mailbox object ID:  $mailboxObjectId"
Write-Host ''
Write-Host 'Checklist (not changed by this script):' -ForegroundColor White
Write-Host '  [ ] DMARC for your domains moves toward p=reject (ask whoever runs your DNS).'
Write-Host '  [ ] Automatic forwarding to outside addresses is blocked (Defender -> Policies -> Anti-spam -> Outbound).'
Write-Host '  [ ] Quarantine notifications are on for admins (Defender -> Quarantine policies).'
Write-Host '  [ ] The NAS backup does NOT include data/email/cert-*.key (if the key is lost, rotate: about 10 minutes).'
Write-Host ''
$results | Format-Table -AutoSize
if ($results.Status -contains 'FAIL') { exit 1 }
`;
}

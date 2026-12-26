/**
 * setup-mail.ps1: the one, re-runnable script that prepares Microsoft 365 for Halley.
 * The admin wizard serves a copy prefilled with this church's values; scripts/setup-mail.ps1 in
 * the repo is the same script with empty defaults (a test keeps them in sync).
 */

/** Bump when the script's behaviour or report format changes (shown in the report). */
export const SETUP_SCRIPT_VERSION = '3';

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
    3. Uploads Halley's certificate (.cer downloaded from Admin -> Email requests) to that app. Existing
       certificates are kept, so the old one keeps working until Halley activates the new one.
    4. Grants Mail.ReadWrite and Mail.Send ONLY on that one mailbox, using Exchange RBAC for
       Applications scoped by the mailbox's directory object ID (stable across renames).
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

  Diagnostics: every run writes two files to -LogDirectory (default: the current folder):
    halley-mail-setup-<time>.log   full transcript, including every error with its stack
    halley-mail-setup-<time>.json  report of each step, the IDs found, and the raw permission data
  Give the .json to Halley (Admin -> Email requests, step 2, "Choose the file"): Halley compares it
  with its own settings and certificate. Send both files when asking for help; they contain no
  secrets (no keys, tokens, or passwords).

.EXAMPLE
  pwsh -NoProfile -File ./setup-mail.ps1 -Mailbox halley@church.org -CanaryMailbox office@church.org -CertificatePath ./halley-mail.cer
  (-NoProfile: a clean process. Azure Cloud Shell's profile loads the Az modules, whose libraries
  clash with the Exchange Online module's.)
#>
[CmdletBinding()]
param(
  [string]$Mailbox = ${psString(p.mailbox)},
  [string]$DisplayName = ${psString(p.displayName ?? 'Halley')},
  [string]$AppName = ${psString(p.appName ?? 'Halley Mail')},
  [string]$CanaryMailbox = ${psString(p.canaryMailbox)},
  [string]$CertificatePath = ${psString(p.certificatePath ?? './halley-mail.cer')},
  [string]$LogDirectory = '.',
  [switch]$SkipRejectDirectSend,
  [switch]$Yes
)

$ScriptVersion = '${SETUP_SCRIPT_VERSION}'
$ErrorActionPreference = 'Stop'
$ScopeName = 'Halley mailbox only'
$GraphAppId = '00000003-0000-0000-c000-000000000000'

# --- Diagnostics: transcript + JSON report (written even when the script stops early) ------------
$stamp = (Get-Date).ToString('yyyyMMdd-HHmmss')
New-Item -ItemType Directory -Force -Path $LogDirectory | Out-Null
$LogPath = Join-Path (Resolve-Path $LogDirectory) "halley-mail-setup-$stamp.log"
$ReportPath = Join-Path (Resolve-Path $LogDirectory) "halley-mail-setup-$stamp.json"
$transcribing = $false
try { Start-Transcript -Path $LogPath -IncludeInvocationHeader | Out-Null; $transcribing = $true } catch { Write-Warning "Could not start the transcript: $($_.Exception.Message)" }

$report = [ordered]@{
  format = 'halley-mail-setup'
  version = 1
  scriptVersion = $ScriptVersion
  startedAt = (Get-Date).ToUniversalTime().ToString('o')
  finishedAt = $null
  outcome = 'aborted'
  environment = [ordered]@{
    psVersion = $PSVersionTable.PSVersion.ToString()
    psEdition = $PSVersionTable.PSEdition
    os = [System.Runtime.InteropServices.RuntimeInformation]::OSDescription
    culture = (Get-Culture).Name
    modules = @()
    graphContext = $null
    exchangeConnection = $null
  }
  parameters = [ordered]@{ Mailbox = $Mailbox; CanaryMailbox = $CanaryMailbox; AppName = $AppName; CertificatePath = $CertificatePath; SkipRejectDirectSend = [bool]$SkipRejectDirectSend; Yes = [bool]$Yes }
  tenantId = $null
  signedInAs = $null
  mailbox = $null
  mailboxObjectId = $null
  mailboxType = $null
  canaryMailbox = $null
  appName = $AppName
  appId = $null
  appObjectId = $null
  servicePrincipalId = $null
  certificate = $null
  appCertificates = @()
  managementScope = $null
  roleAssignments = @()
  entraMailPermissions = $null
  scopeTests = [ordered]@{ own = $null; canary = $null; ownRaw = @(); canaryRaw = @() }
  rejectDirectSend = $null
  fullAccess = @()
  inboxRules = @()
  steps = [System.Collections.Generic.List[object]]::new()
  error = $null
}

function Get-ErrorInfo($err) {
  $info = [ordered]@{
    # The Exchange module prefixes some messages with "||"
    message = ($err.Exception.Message -replace '^[|]+', '')
    type = $err.Exception.GetType().FullName
    category = $err.CategoryInfo.ToString()
    errorId = $err.FullyQualifiedErrorId
    position = $null
    stack = $err.ScriptStackTrace
    response = $null
    inner = $null
    hint = $null
  }
  if ($err.InvocationInfo) { $info.position = $err.InvocationInfo.PositionMessage }
  # Graph and Exchange cmdlets put the service response (with request-id / correlation ids) here
  if ($err.ErrorDetails -and $err.ErrorDetails.Message) { $info.response = $err.ErrorDetails.Message }
  if ($err.Exception.InnerException) { $info.inner = $err.Exception.InnerException.Message }
  if ($err.Exception -is [System.IO.FileLoadException] -or $info.message -match 'Could not load file or assembly') {
    $info.hint = 'Two PowerShell modules need different versions of the same library (in Azure Cloud Shell, the Az modules its profile loads at startup). Run the script in a clean process: pwsh -NoProfile -File ./setup-mail.ps1 <same arguments>'
  }
  return $info
}

function Step($name, $status, $detail, $errorInfo = $null) {
  $report.steps.Add([ordered]@{ step = $name; status = $status; detail = "$detail"; at = (Get-Date).ToUniversalTime().ToString('o'); error = $errorInfo })
  $color = @{ OK = 'Green'; CHANGED = 'Cyan'; WARN = 'Yellow'; FAIL = 'Red' }[$status]
  Write-Host ("[{0}] {1}: {2}" -f $status, $name, $detail) -ForegroundColor $color
  if ($errorInfo) {
    Write-Host ("        {0} ({1})" -f $errorInfo.type, $errorInfo.errorId) -ForegroundColor DarkGray
    if ($errorInfo.response) { Write-Host ("        Service response: {0}" -f $errorInfo.response) -ForegroundColor DarkGray }
    if ($errorInfo.stack) { Write-Host ("        {0}" -f ($errorInfo.stack -replace "\`n", "\`n        ")) -ForegroundColor DarkGray }
  }
}
function Fail-Step($name, $err) { $info = Get-ErrorInfo $err; Step $name 'FAIL' $(if ($info.hint) { "$($info.message) $($info.hint)" } else { $info.message }) $info }
function Confirm-Step($question) {
  if ($Yes) { return $true }
  return (Read-Host "$question [y/N]") -match '^(y|yes)$'
}
function Thumbprint($bytes) {
  if (-not $bytes) { return $null }
  # Graph stores customKeyIdentifier as the thumbprint's hex text; the SDK returns that text base64-decoded
  # (seen on a real tenant: thumbprint 98F24DAC… came back as bytes F7 C1 76 …)
  $b64 = [Convert]::ToBase64String([byte[]]$bytes)
  if ($b64 -match '^[0-9A-Fa-f]{40}$') { return $b64.ToUpperInvariant() }
  return ([System.BitConverter]::ToString([byte[]]$bytes) -replace '-', '')
}
function CertThumbprint([byte[]]$key) { return [System.Security.Cryptography.X509Certificates.X509Certificate2]::new($key).Thumbprint }

try {
  if (-not $Mailbox) { $Mailbox = Read-Host 'Halley mailbox address (e.g., halley@church.org)' }
  if (-not $CanaryMailbox) { $CanaryMailbox = Read-Host 'Another mailbox Halley must NOT reach (e.g., office@church.org)' }
  $Mailbox = $Mailbox.Trim().ToLowerInvariant()
  $CanaryMailbox = $CanaryMailbox.Trim().ToLowerInvariant()
  $report.mailbox = $Mailbox
  $report.canaryMailbox = $CanaryMailbox

  # Modules already loaded in this session (e.g., Az, which Azure Cloud Shell's profile loads) can hold
  # library versions the Exchange module can't use. Warn before signing in.
  $preloaded = @(Get-Module | Where-Object { $_.Name -like 'Az.*' -or $_.Name -eq 'Az' } | ForEach-Object { "$($_.Name) $($_.Version)" })
  $report.environment.preloadedModules = $preloaded
  if ($preloaded.Count) {
    Step 'Clean session' 'WARN' ("Az modules are already loaded in this PowerShell session (" + ($preloaded -join ', ') + "); they can clash with Exchange Online. If a later step fails with 'Could not load file or assembly', run: pwsh -NoProfile -File ./setup-mail.ps1 <same arguments>.")
  }

  # --- Modules and sign-in (everything after this needs them) ------------------------------------
  try {
    foreach ($m in @('ExchangeOnlineManagement', 'Microsoft.Graph.Applications', 'Microsoft.Graph.Identity.DirectoryManagement')) {
      if (-not (Get-Module -ListAvailable -Name $m)) {
        if (Confirm-Step "Install PowerShell module $m for the current user?") {
          # PowerShell 7.4+ ships PSResourceGet; older versions have PowerShellGet's Install-Module
          if (Get-Command Install-PSResource -ErrorAction SilentlyContinue) {
            Install-PSResource -Name $m -Scope CurrentUser -TrustRepository -Quiet
          } elseif (Get-Command Install-Module -ErrorAction SilentlyContinue) {
            Install-Module $m -Scope CurrentUser -Force -AllowClobber
          } else { throw "Neither Install-PSResource nor Install-Module is available to install $m. Install it manually, then rerun." }
          if (-not (Get-Module -ListAvailable -Name $m)) { throw "Installing $m did not make it available." }
        } else { throw "Module $m is required." }
      }
      $mod = Get-Module -ListAvailable -Name $m | Sort-Object Version -Descending | Select-Object -First 1
      $report.environment.modules += [ordered]@{ name = $m; version = $mod.Version.ToString(); path = $mod.ModuleBase }
    }
    Import-Module ExchangeOnlineManagement
    Import-Module Microsoft.Graph.Applications
    Import-Module Microsoft.Graph.Identity.DirectoryManagement
    Step 'Modules' 'OK' (($report.environment.modules | ForEach-Object { "$($_.name) $($_.version)" }) -join ', ')
  } catch { Fail-Step 'Modules' $_; throw }

  try {
    Connect-MgGraph -Scopes 'Application.ReadWrite.All', 'Directory.Read.All' -NoWelcome
    $ctx = Get-MgContext
    $report.tenantId = $ctx.TenantId
    $report.signedInAs = $ctx.Account
    $report.environment.graphContext = [ordered]@{ account = $ctx.Account; tenantId = $ctx.TenantId; scopes = @($ctx.Scopes); environment = "$($ctx.Environment)"; authType = "$($ctx.AuthType)" }
    Step 'Sign in to Microsoft Graph' 'OK' "$($ctx.Account) in tenant $($ctx.TenantId)"
  } catch { Fail-Step 'Sign in to Microsoft Graph' $_; throw }
  try {
    Connect-ExchangeOnline -ShowBanner:$false
    $conn = Get-ConnectionInformation | Select-Object -First 1
    if ($conn) { $report.environment.exchangeConnection = [ordered]@{ user = $conn.UserPrincipalName; tenantId = "$($conn.TenantID)"; moduleVersion = "$((Get-Module -ListAvailable ExchangeOnlineManagement | Sort-Object Version -Descending | Select-Object -First 1).Version)"; state = "$($conn.State)"; connectionUri = "$($conn.ConnectionUri)" } }
    if ($conn -and $report.tenantId -and "$($conn.TenantID)" -ne "$($report.tenantId)") {
      Step 'Sign in to Exchange Online' 'FAIL' "Exchange is connected to tenant $($conn.TenantID), but Graph is connected to tenant $($report.tenantId). Sign in to both with the same account."
      throw 'Tenant mismatch between Graph and Exchange sign-ins.'
    }
    Step 'Sign in to Exchange Online' 'OK' "$($conn.UserPrincipalName)"
  } catch { if (-not ($report.steps | Where-Object { $_.step -eq 'Sign in to Exchange Online' })) { Fail-Step 'Sign in to Exchange Online' $_ }; throw }

  # --- 1. Shared mailbox ---------------------------------------------------------------------------
  # The address must be on one of the tenant's accepted domains (Exchange refuses others)
  try {
    $accepted = @(Get-AcceptedDomain | ForEach-Object { "$($_.DomainName)".ToLowerInvariant() })
    $report.acceptedDomains = $accepted
    $mailboxDomain = $Mailbox.Split('@')[-1]
    if ($accepted.Count -and $accepted -notcontains $mailboxDomain) {
      Step 'Mailbox domain' 'FAIL' ("$mailboxDomain is not an accepted domain in this Microsoft 365 organization, so no mailbox can use it. Accepted domains: " + ($accepted -join ', ') + ". Use one of these for the Halley mailbox (and in Halley's settings), or add $mailboxDomain in the Microsoft 365 admin center (Settings -> Domains) and rerun.")
      throw "The mailbox domain $mailboxDomain is not an accepted domain."
    }
    Step 'Mailbox domain' 'OK' "$mailboxDomain is an accepted domain"
  } catch { if (-not ($report.steps | Where-Object { $_.step -eq 'Mailbox domain' })) { Fail-Step 'Mailbox domain' $_ }; throw }
  try {
    # Get-Mailbox, not the Get-EXO* REST cmdlets: those load their own Microsoft.OData.Core, which
    # clashes with a different version already loaded by other modules (seen in Azure Cloud Shell)
    $mbx = Get-Mailbox -Identity $Mailbox -ErrorAction SilentlyContinue
    if (-not $mbx) {
      New-Mailbox -Shared -Name $DisplayName -DisplayName $DisplayName -PrimarySmtpAddress $Mailbox | Out-Null
      Step 'Shared mailbox' 'CHANGED' "Created $Mailbox"
    } else {
      Step 'Shared mailbox' 'OK' "$Mailbox exists ($($mbx.RecipientTypeDetails))"
    }
    # A new mailbox gets its directory object ID a little later; the scope filter needs it
    for ($i = 0; $i -lt 24 -and -not "$($mbx.ExternalDirectoryObjectId)"; $i++) {
      Start-Sleep -Seconds 5
      $mbx = Get-Mailbox -Identity $Mailbox -ErrorAction SilentlyContinue
    }
    $mailboxObjectId = "$($mbx.ExternalDirectoryObjectId)"
    if (-not $mailboxObjectId) { throw "$Mailbox has no directory object ID yet (new mailboxes can take a few minutes). Rerun the script in 10 minutes." }
    $report.mailboxObjectId = $mailboxObjectId
    $report.mailboxType = "$($mbx.RecipientTypeDetails)"
    if ("$($mbx.RecipientTypeDetails)" -ne 'SharedMailbox') { Step 'Mailbox type' 'WARN' "$Mailbox is a $($mbx.RecipientTypeDetails), not a shared mailbox. It works, but needs a license." }
  } catch { Fail-Step 'Shared mailbox' $_; throw }

  # --- 2. App registration -------------------------------------------------------------------------
  try {
    $app = Get-MgApplication -Filter "displayName eq '$($AppName.Replace("'", "''"))'" -All
    if (@($app).Count -gt 1) { Step 'Duplicate apps' 'WARN' "$(@($app).Count) apps are named '$AppName'; using the first ($(@($app)[0].AppId)). Rename or delete the others to avoid confusion." }
    $app = @($app) | Select-Object -First 1
    if (-not $app) {
      $app = New-MgApplication -DisplayName $AppName -SignInAudience 'AzureADMyOrg'
      Step 'App registration' 'CHANGED' "Created $AppName ($($app.AppId))"
    } else {
      Step 'App registration' 'OK' "$AppName exists ($($app.AppId))"
    }
    $report.appId = $app.AppId
    $report.appObjectId = $app.Id
    $sp = Get-MgServicePrincipal -Filter "appId eq '$($app.AppId)'" | Select-Object -First 1
    if (-not $sp) { $sp = New-MgServicePrincipal -AppId $app.AppId; Step 'Enterprise app' 'CHANGED' 'Created service principal' }
    $report.servicePrincipalId = $sp.Id
  } catch { Fail-Step 'App registration' $_; throw }

  # --- 3. Certificate ------------------------------------------------------------------------------
  try {
    if (Test-Path $CertificatePath) {
      $bytes = [System.IO.File]::ReadAllBytes((Resolve-Path $CertificatePath))
      $cert = [System.Security.Cryptography.X509Certificates.X509Certificate2]::new($bytes)
      $report.certificate = [ordered]@{ path = "$(Resolve-Path $CertificatePath)"; thumbprint = $cert.Thumbprint; subject = $cert.Subject; notBefore = $cert.NotBefore.ToUniversalTime().ToString('o'); notAfter = $cert.NotAfter.ToUniversalTime().ToString('o') }
      $existing = @($app.KeyCredentials)
      $existingThumbs = @($existing | ForEach-Object { Thumbprint $_.CustomKeyIdentifier })
      $needUpload = $existingThumbs -notcontains $cert.Thumbprint
      $hasDuplicates = @($existingThumbs | Group-Object | Where-Object { $_.Count -gt 1 }).Count -gt 0
      if (-not $needUpload -and -not $hasDuplicates) {
        Step 'Certificate' 'OK' "Already uploaded (thumbprint $($cert.Thumbprint), expires $($cert.NotAfter.ToString('yyyy-MM-dd')))"
      } else {
        # PATCH replaces the whole collection, so existing certificates are sent back in full. GET only returns
        # the key bytes with $select=keyCredentials on a single app (learn.microsoft.com/graph/applications-how-to-add-certificate,
        # .../resources/keycredential), hence the second read. Sending existing entries without key bytes is undocumented.
        $withKeys = @((Get-MgApplication -ApplicationId $app.Id -Property 'keyCredentials').KeyCredentials)
        $missing = @($withKeys | Where-Object { -not $_.Key })
        if ($missing.Count) { throw "Could not read the existing certificates' key data from Microsoft Graph ($($missing.Count) without a key), so adding a certificate would remove them. Add it in Entra -> App registrations -> $AppName -> Certificates & secrets instead." }
        # One entry per certificate (earlier versions of this script could add the same one twice)
        $seen = @{}
        $keys = @()
        foreach ($k in $withKeys) {
          $t = CertThumbprint $k.Key
          if ($seen.ContainsKey($t)) { continue }
          $seen[$t] = $true
          $keys += @{ Type = $k.Type; Usage = $k.Usage; Key = $k.Key; CustomKeyIdentifier = $k.CustomKeyIdentifier; DisplayName = $k.DisplayName }
        }
        $removed = $withKeys.Count - $keys.Count
        if ($needUpload) { $keys += @{ Type = 'AsymmetricX509Cert'; Usage = 'Verify'; Key = $bytes; DisplayName = "Halley $($cert.NotAfter.ToString('yyyy-MM-dd'))" } }
        Update-MgApplication -ApplicationId $app.Id -KeyCredentials $keys
        $what = @()
        if ($needUpload) { $what += "Uploaded thumbprint $($cert.Thumbprint) (expires $($cert.NotAfter.ToString('yyyy-MM-dd'))). Older certificates were kept." } else { $what += "Thumbprint $($cert.Thumbprint) was already uploaded." }
        if ($removed) { $what += "Removed $removed duplicate certificate entr$(if ($removed -eq 1) { 'y' } else { 'ies' })." }
        Step 'Certificate' 'CHANGED' ($what -join ' ')
      }
    } else {
      Step 'Certificate' 'WARN' "No certificate at $CertificatePath. Download it from Halley (Admin -> Email requests, step 2) and rerun."
    }
  } catch { Fail-Step 'Certificate' $_ }
  try {
    $fresh = Get-MgApplication -ApplicationId $app.Id
    $report.appCertificates = @($fresh.KeyCredentials | ForEach-Object {
        [ordered]@{ thumbprint = (Thumbprint $_.CustomKeyIdentifier); keyId = "$($_.KeyId)"; displayName = $_.DisplayName; type = $_.Type; usage = $_.Usage; startDateTime = if ($_.StartDateTime) { $_.StartDateTime.ToUniversalTime().ToString('o') } else { $null }; endDateTime = if ($_.EndDateTime) { $_.EndDateTime.ToUniversalTime().ToString('o') } else { $null } }
      })
    $expired = @($report.appCertificates | Where-Object { $_.endDateTime -and ([datetime]$_.endDateTime) -lt (Get-Date) })
    if ($expired.Count) { Step 'Expired certificates' 'WARN' ("Expired certificates on the app (safe to remove): " + (($expired | ForEach-Object { $_.thumbprint }) -join ', ')) }
  } catch { Fail-Step 'Read app certificates' $_ }

  # --- 4. Mailbox-scoped permissions (RBAC for Applications) ---------------------------------------
  try {
    if (-not (Get-ServicePrincipal -Identity $app.AppId -ErrorAction SilentlyContinue)) {
      New-ServicePrincipal -AppId $app.AppId -ObjectId $sp.Id -DisplayName $AppName | Out-Null
      Step 'Exchange service principal' 'CHANGED' 'Registered the app with Exchange'
    } else {
      Step 'Exchange service principal' 'OK' 'Registered'
    }
  } catch { Fail-Step 'Exchange service principal' $_ }
  try {
    $filter = "ExternalDirectoryObjectId -eq '$mailboxObjectId'"
    $scope = Get-ManagementScope -Identity $ScopeName -ErrorAction SilentlyContinue
    if (-not $scope) {
      New-ManagementScope -Name $ScopeName -RecipientRestrictionFilter $filter | Out-Null
      Step 'Management scope' 'CHANGED' "Created '$ScopeName' ($filter)"
    } elseif ($scope.RecipientFilter -notmatch [regex]::Escape($mailboxObjectId)) {
      Set-ManagementScope -Identity $ScopeName -RecipientRestrictionFilter $filter
      Step 'Management scope' 'CHANGED' "Updated the scope to the current mailbox (was: $($scope.RecipientFilter))"
    } else {
      Step 'Management scope' 'OK' "'$ScopeName' targets the Halley mailbox by object ID"
    }
    $scope = Get-ManagementScope -Identity $ScopeName
    $report.managementScope = [ordered]@{ name = $ScopeName; filter = "$($scope.RecipientFilter)" }
  } catch { Fail-Step 'Management scope' $_ }
  foreach ($role in @('Application Mail.ReadWrite', 'Application Mail.Send')) {
    try {
      $assigned = Get-ManagementRoleAssignment -Role $role -ErrorAction SilentlyContinue | Where-Object { $_.App -eq $sp.Id -or $_.RoleAssigneeName -eq $sp.Id -or $_.RoleAssignee -eq $sp.Id }
      if (-not $assigned) {
        New-ManagementRoleAssignment -App $app.AppId -Role $role -CustomResourceScope $ScopeName | Out-Null
        Step $role 'CHANGED' 'Granted on the Halley mailbox only'
      } elseif (@($assigned | Where-Object { $_.CustomResourceScope -ne $ScopeName }).Count) {
        Step $role 'FAIL' ("Granted with another scope: " + (($assigned | ForEach-Object { "$($_.Name) scope=$($_.CustomResourceScope)" }) -join '; ') + ". Remove that assignment (Remove-ManagementRoleAssignment) and rerun.")
      } else {
        Step $role 'OK' 'Granted'
      }
    } catch { Fail-Step $role $_ }
  }
  try {
    $report.roleAssignments = @(Get-ManagementRoleAssignment -ErrorAction SilentlyContinue | Where-Object { $_.RoleAssigneeName -eq $sp.Id -or $_.RoleAssignee -eq $sp.Id -or $_.App -eq $sp.Id } | ForEach-Object {
        [ordered]@{ name = $_.Name; role = "$($_.Role)"; scope = "$($_.CustomResourceScope)"; recipientWriteScope = "$($_.RecipientWriteScope)"; enabled = [bool]$_.Enabled }
      })
  } catch { Fail-Step 'Read role assignments' $_ }

  # --- 5. No tenant-wide Mail permissions in Entra -------------------------------------------------
  try {
    $graphSp = Get-MgServicePrincipal -Filter "appId eq '$GraphAppId'"
    $mailRoles = @($graphSp.AppRoles | Where-Object { $_.Value -like 'Mail.*' -or $_.Value -like 'MailboxSettings.*' })
    $granted = @(Get-MgServicePrincipalAppRoleAssignment -ServicePrincipalId $sp.Id | Where-Object { $mailRoles.Id -contains $_.AppRoleId })
    $report.entraMailPermissions = @($granted | ForEach-Object { $id = $_.AppRoleId; ($mailRoles | Where-Object { $_.Id -eq $id }).Value })
    if ($granted.Count -gt 0) {
      Step 'Entra Mail permissions' 'FAIL' ("The app has tenant-wide permissions in Entra: " + ($report.entraMailPermissions -join ', ') + ". Remove them (Entra -> App registrations -> API permissions); they expose every mailbox.")
    } else {
      Step 'Entra Mail permissions' 'OK' 'None (access comes only from the mailbox-scoped grant)'
    }
  } catch { Fail-Step 'Entra Mail permissions' $_ }
  try {
    $owners = @(Get-MgApplicationOwner -ApplicationId $app.Id)
    if ($owners.Count -lt 2) { Step 'App owners' 'WARN' "The app has $($owners.Count) $(if ($owners.Count -eq 1) { 'owner' } else { 'owners' }). Add a second owner so someone else can maintain it." } else { Step 'App owners' 'OK' "$($owners.Count) owners" }
  } catch { Fail-Step 'App owners' $_ }

  # --- 6. Prove the scope --------------------------------------------------------------------------
  try {
    # Scope or role changes made in this run take a few minutes to apply across Exchange: re-test then
    $changedThisRun = @($report.steps | Where-Object { $_.status -eq 'CHANGED' -and ($_.step -eq 'Management scope' -or $_.step -like 'Application Mail.*') }).Count -gt 0
    # -Resource by GUID, a form the docs list (Name, DN, Canonical DN, GUID). On a real tenant, the canary given
    # by email address came back in scope although the scope filter only matched the Halley mailbox; by GUID it was
    # correctly out of scope.
    $resourceOf = { param($addr) $r = Get-Recipient -Identity $addr -ErrorAction SilentlyContinue; if ($r -and "$($r.Guid)") { "$($r.Guid)" } else { $addr } }
    $ownResource = & $resourceOf $Mailbox
    $canaryResource = & $resourceOf $CanaryMailbox
    $report.scopeTests.resources = [ordered]@{ own = $ownResource; canary = $canaryResource }
    $attempt = 0
    do {
      Start-Sleep -Seconds $(if ($attempt) { 30 } else { 5 })
      $attempt++
      # Canary first: on a real tenant, the canary tested right after the Halley mailbox came back in scope,
      # while the same canary tested on its own (or first) was correctly out of scope.
      $otherRows = @(Test-ServicePrincipalAuthorization -Identity $app.AppId -Resource $canaryResource)
      Start-Sleep -Seconds 3
      $ownRows = @(Test-ServicePrincipalAuthorization -Identity $app.AppId -Resource $ownResource)
    } while ($changedThisRun -and $attempt -lt 8 -and (@($otherRows | Where-Object { $_.InScope }).Count -or -not @($ownRows | Where-Object { $_.InScope }).Count))
    $report.scopeTests.attempts = $attempt
    $report.scopeTests.firstCanaryRaw = $null
    if (@($otherRows | Where-Object { $_.InScope }).Count) {
      # Ask once more, on its own after a pause, before believing it
      $report.scopeTests.firstCanaryRaw = @($otherRows | ForEach-Object { [ordered]@{ role = "$($_.RoleName)"; scope = "$($_.AllowedResourceScope)"; inScope = [bool]$_.InScope } })
      Start-Sleep -Seconds 10
      $otherRows = @(Test-ServicePrincipalAuthorization -Identity $app.AppId -Resource $canaryResource)
    }
    # Who the scope filter actually covers (independent of the test above)
    $filterOk = $false
    try {
      $scopeFilter = "$((Get-ManagementScope -Identity $ScopeName).RecipientFilter)"
      $matched = @(Get-Recipient -RecipientPreviewFilter $scopeFilter -ResultSize 20 | ForEach-Object { "$($_.PrimarySmtpAddress)".ToLowerInvariant() })
      $report.scopeTests.filterMatches = $matched
      $filterOk = ($matched.Count -eq 1 -and $matched[0] -eq $Mailbox)
      if (-not $filterOk) {
        Step 'Scope filter' 'FAIL' ("The scope filter ($scopeFilter) covers: " + $(if ($matched.Count) { $matched -join ', ' } else { 'nobody' }) + ". It must cover only $Mailbox.")
      } else {
        Step 'Scope filter' 'OK' "Covers only $Mailbox"
      }
    } catch { Fail-Step 'Scope filter' $_ }
    $toRaw = { param($r) [ordered]@{ role = "$($r.RoleName)"; permissions = "$($r.GrantedPermissions)"; scope = "$($r.AllowedResourceScope)"; scopeType = "$($r.ScopeType)"; inScope = [bool]$r.InScope } }
    $report.scopeTests.ownRaw = @($ownRows | ForEach-Object { & $toRaw $_ })
    $report.scopeTests.canaryRaw = @($otherRows | ForEach-Object { & $toRaw $_ })
    $own = @($ownRows | Where-Object { $_.InScope })
    $other = @($otherRows | Where-Object { $_.InScope })
    $report.scopeTests.own = [bool]$own.Count
    $report.scopeTests.canary = [bool]$other.Count
    # Test-ServicePrincipalAuthorization bypasses Exchange's permission cache, so "not in scope" here is a
    # real misconfiguration, not a delay. Real calls from Halley can still be refused for 30 minutes to
    # 2 hours while the cache catches up (learn.microsoft.com/exchange/permissions-exo/application-rbac).
    if ($own.Count) { Step 'Scope: Halley mailbox' 'OK' 'Allowed. Halley itself may be refused for up to 2 hours while Microsoft''s permission cache catches up; Test connection in Halley will show when it works.' } else { Step 'Scope: Halley mailbox' 'FAIL' ('Not allowed. Role assignments found: ' + ((@($ownRows) | ForEach-Object { "$($_.RoleName) scope=$($_.AllowedResourceScope)" }) -join '; ') + '. Check that the management scope filter targets this mailbox, then rerun.') }
    # Exchange contradicting itself: the only grants it reports are through Halley's own scope, and that
    # scope's filter (previewed above) covers only the Halley mailbox. Halley's Test connection settles it.
    $contradiction = $other.Count -and $filterOk -and -not @($other | Where-Object { "$($_.AllowedResourceScope)" -ne $ScopeName }).Count
    $report.scopeTests.canaryContradicted = [bool]$contradiction
    if ($contradiction) { Step "Scope: $CanaryMailbox" 'WARN' ("Exchange's test says Halley could reach this mailbox through '$ScopeName', but that scope's filter covers only $Mailbox, so the test is contradicting itself (seen on real tenants). Check it for real: in Halley, Admin -> Email requests -> Connection -> Test connection must show read and send on $CanaryMailbox denied (403) before you turn email on.") }
    elseif ($other.Count) { Step "Scope: $CanaryMailbox" 'FAIL' ('Halley could reach another mailbox via: ' + (($other | ForEach-Object { "$($_.RoleName) ($($_.AllowedResourceScope))" }) -join ', ') + '. Do not turn email on until this is fixed.' + $(if ($changedThisRun) { " The scope or roles were changed in this run and Exchange can be slow to apply that: rerun the script in 15 minutes before changing anything." } else { '' })) } else { Step "Scope: $CanaryMailbox" 'OK' 'Denied, as it should be' }
  } catch { Fail-Step 'Scope test' $_ }

  # --- 7. RejectDirectSend -------------------------------------------------------------------------
  try {
    $org = Get-OrganizationConfig
    $report.rejectDirectSend = [bool]$org.RejectDirectSend
    if ($SkipRejectDirectSend) {
      Step 'RejectDirectSend' 'WARN' 'Skipped by request'
    } elseif ($org.RejectDirectSend) {
      Step 'RejectDirectSend' 'OK' 'On'
    } elseif (Confirm-Step 'Turn on RejectDirectSend? (Blocks unauthenticated mail claiming to be from your domains. Make sure no scanner or app relies on Direct Send first.)') {
      Set-OrganizationConfig -RejectDirectSend $true
      $report.rejectDirectSend = $true
      Step 'RejectDirectSend' 'CHANGED' 'Turned on'
    } else {
      Step 'RejectDirectSend' 'WARN' 'Left off'
    }
  } catch { Fail-Step 'RejectDirectSend' $_ }

  # --- 8. Who else touches the mailbox ---------------------------------------------------------------
  try {
    $full = @(Get-MailboxPermission -Identity $Mailbox | Where-Object { $_.AccessRights -contains 'FullAccess' -and $_.User -notlike 'NT AUTHORITY*' -and -not $_.IsInherited })
    $report.fullAccess = @($full | ForEach-Object { "$($_.User)" })
    if ($full.Count -gt 0) { Step 'Full Access' 'WARN' ("People with Full Access (they could move mail before Halley sees it): " + ($report.fullAccess -join ', ')) } else { Step 'Full Access' 'OK' 'Nobody' }
  } catch { Fail-Step 'Full Access' $_ }
  try {
    $rules = @(Get-InboxRule -Mailbox $Mailbox -ErrorAction SilentlyContinue)
    $report.inboxRules = @($rules | ForEach-Object { [ordered]@{ name = $_.Name; enabled = [bool]$_.Enabled; description = "$($_.Description)" } })
    if ($rules.Count -gt 0) { Step 'Inbox rules' 'WARN' ("Inbox rules exist (they can move mail away from Halley): " + (($rules | ForEach-Object { $_.Name }) -join ', ')) } else { Step 'Inbox rules' 'OK' 'None' }
  } catch { Fail-Step 'Inbox rules' $_ }

  $report.outcome = if ($report.steps.status -contains 'FAIL') { 'failed' } elseif ($report.steps.status -contains 'WARN') { 'warnings' } else { 'ok' }

  Write-Host ''
  Write-Host 'For Halley (it also reads these from the report below):' -ForegroundColor White
  Write-Host "  Tenant ID:          $($report.tenantId)"
  Write-Host "  App (client) ID:    $($report.appId)"
  Write-Host "  Mailbox:            $Mailbox"
  Write-Host "  Mailbox object ID:  $($report.mailboxObjectId)"
  Write-Host ''
  Write-Host 'Checklist (not changed by this script):' -ForegroundColor White
  Write-Host '  [ ] Move DMARC for your domains toward p=reject (ask whoever runs your DNS).'
  Write-Host '  [ ] Automatic forwarding to outside addresses is blocked (Defender -> Policies -> Anti-spam -> Outbound).'
  Write-Host '  [ ] Quarantine notifications are on for admins (Defender -> Quarantine policies).'
  Write-Host '  [ ] The NAS backup does NOT include data/email/cert-*.key (if the key is lost, renew the certificate: about 10 minutes).'
  Write-Host ''
  $report.steps | ForEach-Object { [pscustomobject]@{ Step = $_.step; Status = $_.status; Detail = $_.detail } } | Format-Table -AutoSize
} catch {
  $report.outcome = 'aborted'
  $report.error = Get-ErrorInfo $_
  Write-Host ''
  Write-Host "Setup stopped: $($_.Exception.Message)" -ForegroundColor Red
  if ($report.error.hint) { Write-Host $report.error.hint -ForegroundColor Yellow }
  if ($report.error.response) { Write-Host "Service response: $($report.error.response)" -ForegroundColor Red }
  Write-Host 'The steps after this one did not run. Fix the problem above and rerun; the script is safe to run again.' -ForegroundColor Red
} finally {
  $report.finishedAt = (Get-Date).ToUniversalTime().ToString('o')
  try {
    $report | ConvertTo-Json -Depth 10 | Set-Content -Path $ReportPath -Encoding utf8
    Write-Host ''
    Write-Host "Report:     $ReportPath" -ForegroundColor White
    Write-Host '            Give it to Halley: Admin -> Email requests, step 2, "Choose the file".'
  } catch { Write-Warning "Could not write the report to $($ReportPath): $($_.Exception.Message)" }
  if ($transcribing) {
    try { Stop-Transcript | Out-Null } catch { Write-Warning "Could not stop the transcript: $($_.Exception.Message)" }
    Write-Host "Transcript: $LogPath" -ForegroundColor White
  }
  Write-Host '            Send both files when asking for help; they contain no keys, tokens, or passwords.'
}
if ($report.outcome -eq 'failed' -or $report.outcome -eq 'aborted') { exit 1 }
`;
}

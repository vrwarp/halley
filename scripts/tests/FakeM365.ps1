<#
  A stateful fake of the Microsoft 365 surface setup-mail.ps1 uses: Microsoft Graph PowerShell
  (Microsoft.Graph.Applications / Identity.DirectoryManagement) and Exchange Online PowerShell.

  The fakes are global functions, which take precedence over any real cmdlets of the same name.
  Each one:
    - accepts the same parameters the real cmdlet does (for the parameters the script uses),
    - honours -ErrorAction like a real cmdlet (not-found is a non-terminating error), and
    - returns objects with the real property names and types (byte[] CustomKeyIdentifier,
      DateTime EndDateTime, RecipientTypeDetails, ExternalDirectoryObjectId, ...).
  Behaviour that matters to the script is modelled, not stubbed:
    - Update-MgApplication replaces KeyCredentials. Entries without key bytes are kept only if their
      KeyId matches an existing credential (GET never returns key bytes). Graph derives
      customKeyIdentifier (the SHA-1 thumbprint) and the dates from the certificate.
    - New-ManagementRoleAssignment -App needs the app registered with Exchange (New-ServicePrincipal)
      and the custom scope to exist.
    - Test-ServicePrincipalAuthorization evaluates each assignment's scope filter against the
      resource's ExternalDirectoryObjectId; an unscoped assignment covers every mailbox.
  Failures can be injected per command (Fail) and look like the services' errors: the exception
  message plus ErrorDetails holding the response with request-id / client-request-id.

  The assumptions about the real services are stated above; the first real run's report confirms
  or corrects them.
#>

$global:FakeGraphAppId = '00000003-0000-0000-c000-000000000000'

function New-FakeTenant {
  param(
    [string]$TenantId = '11111111-2222-3333-4444-555555555555',
    [string]$Account = 'admin@church.org',
    [string]$ExchangeTenantId,
    [string[]]$Mailboxes = @('office@church.org', 'pastor@church.org'),
    [switch]$PropagationPending,
    [string[]]$AcceptedDomains = @('church.org', 'church.onmicrosoft.com')
  )
  $boxes = [ordered]@{}
  $i = 0
  foreach ($m in $Mailboxes) {
    $i++
    $boxes[$m] = [pscustomobject]@{
      PrimarySmtpAddress = $m
      DisplayName = $m.Split('@')[0]
      RecipientTypeDetails = 'UserMailbox'
      ExternalDirectoryObjectId = ('aaaaaaaa-0000-0000-0000-{0:D12}' -f $i)
      Guid = [guid]::NewGuid().ToString()
    }
  }
  # Application permission ids from learn.microsoft.com/graph/permissions-reference
  $graphRoles = @(
    @{ Value = 'Mail.Read'; Id = '810c84a8-4a9e-49e6-bf7d-12d183f40d01' },
    @{ Value = 'Mail.ReadWrite'; Id = 'e2a3a72e-5f79-4c64-b1b1-878b674786c9' },
    @{ Value = 'Mail.Send'; Id = 'b633e1c5-b582-4048-a93e-9f11b44c7e96' },
    @{ Value = 'MailboxSettings.Read'; Id = '40f97065-3a51-4d41-8e7b-fbd1c4d9fe42' },
    @{ Value = 'Application.Read.All'; Id = '9a5d68dd-52b0-4cc2-bd40-abcf44ac3a30' }
  ) | ForEach-Object { [pscustomobject]@{ Value = $_.Value; Id = $_.Id; DisplayName = $_.Value; AllowedMemberTypes = @('Application') } }
  $global:FakeTenant = [ordered]@{
    TenantId = $TenantId
    ExchangeTenantId = if ($ExchangeTenantId) { $ExchangeTenantId } else { $TenantId }
    Account = $Account
    Mailboxes = $boxes
    Applications = [System.Collections.Generic.List[object]]::new()
    ServicePrincipals = [System.Collections.Generic.List[object]]::new()
    GraphServicePrincipal = [pscustomobject]@{ Id = 'sp-graph'; AppId = $global:FakeGraphAppId; DisplayName = 'Microsoft Graph'; AppRoles = $graphRoles }
    AppRoleAssignments = [System.Collections.Generic.List[object]]::new()
    Owners = @{}
    ExchangeServicePrincipals = [System.Collections.Generic.List[object]]::new()
    Scopes = [ordered]@{}
    RoleAssignments = [System.Collections.Generic.List[object]]::new()
    RejectDirectSend = $false
    MailboxPermissions = @{}
    InboxRules = @{}
    PropagationPending = [bool]$PropagationPending
    AcceptedDomains = @($AcceptedDomains)
    Fail = @{}
    KeyBytes = @{}
    StaleScopeTests = 0
    EmailResourceUnreliable = $false
    # Real tenant, 2026-12: the canary tested straight after the Halley mailbox came back in scope; tested
    # first or on its own it was out of scope. Modelled as: the call right after an in-scope answer repeats it.
    ScopeTestEchoesPrevious = $false
    LastScopeTestInScope = $false
    # Exchange's test keeps reporting the canary in scope through a correct scope (contradiction)
    ScopeTestAlwaysInScope = $false
    Calls = [System.Collections.Generic.List[string]]::new()
    Seq = 0
  }
  return $global:FakeTenant
}

function global:Next-Id([string]$prefix) {
  $global:FakeTenant.Seq++
  return ('{0}-{1:D4}-0000-0000-000000000000' -f $prefix, $global:FakeTenant.Seq)
}

function global:Fake-Error([string]$message, [string]$errorId, [string]$category = 'NotSpecified', [object]$target = $null, [hashtable]$response = $null) {
  $ex = [System.Exception]::new($message)
  $rec = [System.Management.Automation.ErrorRecord]::new($ex, $errorId, [System.Management.Automation.ErrorCategory]::$category, $target)
  if ($response) {
    $body = [ordered]@{ error = [ordered]@{ code = $errorId; message = $message; innerError = [ordered]@{ 'request-id' = $response.requestId; 'client-request-id' = $response.clientRequestId; date = '2026-11-30T10:00:00' } } }
    $rec.ErrorDetails = [System.Management.Automation.ErrorDetails]::new(($body | ConvertTo-Json -Depth 5 -Compress))
  }
  return $rec
}

<#
  An error as the Graph PowerShell SDK (v2) prints it: everything, including request-id, is in the
  exception message; ErrorDetails is not relied on (not documented). Layout from
  msgraph-sdk-powershell issues #2848 and #3328; Request_ResourceNotFound text from the Graph error docs.
#>
function global:Graph-Error([string]$cmdletId, [int]$status, [string]$statusText, [string]$code, [string]$message) {
  $rid = [guid]::NewGuid().ToString()
  $text = "$message`n`nStatus: $status ($statusText)`nErrorCode: $code`nDate: 2026-11-30T10:00:00`n`nHeaders:`nStrict-Transport-Security     : max-age=31536000`nrequest-id                    : $rid`nclient-request-id             : $([guid]::NewGuid())`nx-ms-ags-diagnostic           : {`"ServerInfo`":{`"DataCenter`":`"West US 2`"}}`nDate                          : Mon, 30 Nov 2026 10:00:00 GMT"
  $cat = if ($status -eq 404) { 'ObjectNotFound' } elseif ($status -eq 403) { 'PermissionDenied' } else { 'InvalidOperation' }
  return [System.Management.Automation.ErrorRecord]::new([System.Exception]::new($text), "$code,Microsoft.Graph.PowerShell.Cmdlets.$cmdletId", [System.Management.Automation.ErrorCategory]::$cat, $null)
}

<# Records the call; throws the injected failure for this command, if any. #>
function global:Enter-Fake([System.Management.Automation.PSCmdlet]$cmdlet, [string]$name) {
  $global:FakeTenant.Calls.Add($name)
  $f = $global:FakeTenant.Fail[$name]
  if (-not $f) { return }
  if ($name -eq 'Connect-MgGraph') {
    # Sign-in failures come from MSAL: the AADSTS text in the message, no service response
    $cmdlet.ThrowTerminatingError((Fake-Error $f.Message $f.ErrorId $f.Category))
  } elseif ($name -like '*-Mg*') {
    $cmdlet.ThrowTerminatingError((Graph-Error "$($name.Replace('-', ''))_Fake" 403 'Forbidden' $f.ErrorId $f.Message))
  } else {
    $cmdlet.ThrowTerminatingError((Fake-Error $f.Message $f.ErrorId $f.Category $null @{ requestId = 'req-' + $name; clientRequestId = 'corr-' + $name }))
  }
}

# --- Sessions ---------------------------------------------------------------------------------------
function global:Connect-MgGraph {
  [CmdletBinding()] param([string[]]$Scopes, [switch]$NoWelcome)
  Enter-Fake $PSCmdlet 'Connect-MgGraph'
  $global:FakeTenant.GraphScopes = $Scopes
  $global:FakeTenant.GraphConnected = $true
}
function global:Get-MgContext {
  [CmdletBinding()] param()
  if (-not $global:FakeTenant.GraphConnected) { return $null }
  [pscustomobject]@{ Account = $global:FakeTenant.Account; TenantId = $global:FakeTenant.TenantId; Scopes = $global:FakeTenant.GraphScopes; Environment = 'Global'; AuthType = 'Delegated' }
}
function global:Connect-ExchangeOnline {
  [CmdletBinding()] param([switch]$ShowBanner)
  Enter-Fake $PSCmdlet 'Connect-ExchangeOnline'
  $global:FakeTenant.ExoConnected = $true
}
function global:Get-ConnectionInformation {
  [CmdletBinding()] param()
  if (-not $global:FakeTenant.ExoConnected) { return }
  # Property names and sample values from learn.microsoft.com/powershell/module/exchangepowershell/get-connectioninformation
  [pscustomobject]@{ ConnectionId = 1; State = 'Connected'; Id = 1; Name = 'ExchangeOnline_1'; UserPrincipalName = $global:FakeTenant.Account; ConnectionUri = 'https://outlook.office365.com'; TenantID = [string]$global:FakeTenant.ExchangeTenantId; TokenStatus = 'Active'; Organization = $null; AppId = $null; CertificateAuthentication = $false; ModuleName = '/tmp/tmpEXO_abc'; ModulePrefix = ''; ConnectionUsedForInbuiltCmdlets = $true; IsEopSession = $false }
}

# --- Exchange: mailboxes --------------------------------------------------------------------------
function global:Get-Mailbox {
  [CmdletBinding()] param([Parameter(Position = 0)][string]$Identity)
  Enter-Fake $PSCmdlet 'Get-Mailbox'
  $m = $global:FakeTenant.Mailboxes[$Identity.ToLowerInvariant()]
  if (-not $m) {
    # Not-found text as Exchange's ManagementObjectNotFoundException words it (the exact text is not on Learn)
    $PSCmdlet.WriteError((Fake-Error ("The operation couldn't be performed because object '" + $Identity + "' couldn't be found on 'NAMPR00A000.PROD.OUTLOOK.COM'.") 'ManagementObjectNotFoundException' 'ObjectNotFound' $Identity))
    return
  }
  $m
}
function global:Get-AcceptedDomain {
  [CmdletBinding()] param()
  Enter-Fake $PSCmdlet 'Get-AcceptedDomain'
  # Property names per learn.microsoft.com/powershell/module/exchangepowershell/get-accepteddomain
  foreach ($d in $global:FakeTenant.AcceptedDomains) { [pscustomobject]@{ Name = $d; DomainName = $d; DomainType = 'Authoritative'; Default = ($d -eq $global:FakeTenant.AcceptedDomains[0]) } }
}
function global:Get-Recipient {
  [CmdletBinding()] param([Parameter(Position = 0)][string]$Identity, [string]$RecipientPreviewFilter, [object]$ResultSize)
  Enter-Fake $PSCmdlet 'Get-Recipient'
  $all = @($global:FakeTenant.Mailboxes.Values)
  if ($RecipientPreviewFilter) {
    # The only filter form the script writes: ExternalDirectoryObjectId -eq '<id>'
    if ($RecipientPreviewFilter -match "^ExternalDirectoryObjectId -eq '([^']*)'$") { $id = $Matches[1]; return $all | Where-Object { $_.ExternalDirectoryObjectId -eq $id } }
    $PSCmdlet.ThrowTerminatingError((Fake-Error "Fake: unsupported filter $RecipientPreviewFilter" 'NotImplemented' 'NotImplemented'))
  }
  $m = $global:FakeTenant.Mailboxes[$Identity.ToLowerInvariant()]
  if (-not $m) { $PSCmdlet.WriteError((Fake-Error "The operation couldn't be performed because object '$Identity' couldn't be found on 'NAMPR00A000.PROD.OUTLOOK.COM'." 'ManagementObjectNotFoundException' 'ObjectNotFound' $Identity)); return }
  $m
}
function global:New-Mailbox {
  [CmdletBinding()] param([switch]$Shared, [string]$Name, [string]$DisplayName, [string]$PrimarySmtpAddress)
  Enter-Fake $PSCmdlet 'New-Mailbox'
  $addr = $PrimarySmtpAddress.ToLowerInvariant()
  # Exchange refuses addresses outside the accepted domains (error text from a real run, with the module's "||" prefix)
  if ($global:FakeTenant.AcceptedDomains -notcontains $addr.Split('@')[-1]) { $PSCmdlet.ThrowTerminatingError((Fake-Error "||You can't use the domain $($addr.Split('@')[-1]) because it's not an accepted domain for your organization." 'NotAcceptedDomainException' 'InvalidArgument')) }
  if ($global:FakeTenant.Mailboxes.Contains($addr)) { $PSCmdlet.ThrowTerminatingError((Fake-Error "The proxy address SMTP:$addr is already being used." 'ProxyAddressExistsException' 'InvalidOperation')) }
  $m = [pscustomobject]@{ PrimarySmtpAddress = $addr; DisplayName = $DisplayName; RecipientTypeDetails = $(if ($Shared) { 'SharedMailbox' } else { 'UserMailbox' }); ExternalDirectoryObjectId = (Next-Id 'bbbbbbbb'); Guid = [guid]::NewGuid().ToString() }
  $global:FakeTenant.Mailboxes[$addr] = $m
  $m
}
function global:Get-MailboxPermission {
  [CmdletBinding()] param([Parameter(Position = 0)][string]$Identity)
  Enter-Fake $PSCmdlet 'Get-MailboxPermission'
  [pscustomobject]@{ Identity = $Identity; User = 'NT AUTHORITY\SELF'; AccessRights = @('FullAccess', 'ReadPermission'); IsInherited = $false; Deny = $false }
  foreach ($u in @($global:FakeTenant.MailboxPermissions[$Identity])) { if ($u) { [pscustomobject]@{ Identity = $Identity; User = $u; AccessRights = @('FullAccess'); IsInherited = $false; Deny = $false } } }
}
function global:Get-InboxRule {
  [CmdletBinding()] param([string]$Mailbox)
  Enter-Fake $PSCmdlet 'Get-InboxRule'
  foreach ($r in @($global:FakeTenant.InboxRules[$Mailbox])) { if ($r) { [pscustomobject]@{ Name = $r; Enabled = $true; Description = "If the message: ... Take the following actions: Move the message to folder '$r'" } } }
}
function global:Get-OrganizationConfig {
  [CmdletBinding()] param()
  Enter-Fake $PSCmdlet 'Get-OrganizationConfig'
  [pscustomobject]@{ Name = 'church.onmicrosoft.com'; RejectDirectSend = $global:FakeTenant.RejectDirectSend }
}
function global:Set-OrganizationConfig {
  [CmdletBinding()] param([bool]$RejectDirectSend)
  Enter-Fake $PSCmdlet 'Set-OrganizationConfig'
  $global:FakeTenant.RejectDirectSend = $RejectDirectSend
}

# --- Graph: applications --------------------------------------------------------------------------
function global:Parse-Filter([string]$filter) {
  if ($filter -match "^(\w+) eq '((?:[^']|'')*)'$") { return @{ Field = $Matches[1]; Value = $Matches[2].Replace("''", "'") } }
  throw "Fake Graph: unsupported filter: $filter"
}
function global:Get-MgApplication {
  [CmdletBinding()] param([string]$Filter, [switch]$All, [Alias('ObjectId')][string]$ApplicationId, [Alias('Select')][string[]]$Property)
  Enter-Fake $PSCmdlet 'Get-MgApplication'
  if ($ApplicationId) {
    # -ApplicationId is the object id; an appId here is a 404 (application-get docs)
    $a = $global:FakeTenant.Applications | Where-Object { $_.Id -eq $ApplicationId }
    if (-not $a) { $PSCmdlet.WriteError((Graph-Error 'GetMgApplication_Get' 404 'NotFound' 'Request_ResourceNotFound' "Resource '$ApplicationId' does not exist or one of its queried reference-property objects are not present.")); return }
    # key bytes only with $select=keyCredentials on a single object; otherwise null (keyCredential docs)
    if ($Property -contains 'keyCredentials') {
      return [pscustomobject]@{ Id = $a.Id; KeyCredentials = @($a.KeyCredentials | ForEach-Object { $c = $_.PSObject.Copy(); $c.Key = $global:FakeTenant.KeyBytes[$c.KeyId]; $c }) }
    }
    return $a
  }
  $f = Parse-Filter $Filter
  $global:FakeTenant.Applications | Where-Object { $_.($f.Field) -eq $f.Value }
}
function global:New-MgApplication {
  [CmdletBinding()] param([string]$DisplayName, [string]$SignInAudience)
  Enter-Fake $PSCmdlet 'New-MgApplication'
  $a = [pscustomobject]@{ Id = (Next-Id 'app0bjct'); AppId = (Next-Id 'c11e0000'); DisplayName = $DisplayName; SignInAudience = $SignInAudience; KeyCredentials = @() }
  $global:FakeTenant.Applications.Add($a)
  $a
}
function global:Update-MgApplication {
  [CmdletBinding()] param([string]$ApplicationId, [object[]]$KeyCredentials)
  Enter-Fake $PSCmdlet 'Update-MgApplication'
  $a = $global:FakeTenant.Applications | Where-Object { $_.Id -eq $ApplicationId }
  if (-not $a) { $PSCmdlet.ThrowTerminatingError((Fake-Error "Resource '$ApplicationId' does not exist." 'Request_ResourceNotFound' 'ObjectNotFound')) }
  # PATCH replaces the collection (applications-how-to-add-certificate). The documented way to keep a
  # certificate is to send it again with its key; entries without key bytes are rejected here, which is
  # what nais/azurerator reports (KeyCredentialsInvalidValue). Microsoft Q&A reports the opposite for
  # service principals, so the script must not rely on either.
  foreach ($k in $KeyCredentials) {
    if (-not $k.Key) { $PSCmdlet.WriteError((Graph-Error 'UpdateMgApplication_UpdateExpanded' 400 'BadRequest' 'KeyCredentialsInvalidValue' 'Key credential property is invalid. Key value is required.')); return }
    if ($k.Type -ne 'AsymmetricX509Cert' -or $k.Usage -ne 'Verify') { $PSCmdlet.WriteError((Graph-Error 'UpdateMgApplication_UpdateExpanded' 400 'BadRequest' 'KeyCredentialsInvalidValue' 'Key credential type and usage must be AsymmetricX509Cert and Verify.')); return }
  }
  $global:FakeTenant.KeyBytes.Clear()
  $new = foreach ($k in $KeyCredentials) {
    $c = [System.Security.Cryptography.X509Certificates.X509Certificate2]::new([byte[]]$k.Key)
    $id = [guid]::NewGuid().ToString()
    $global:FakeTenant.KeyBytes[$id] = [byte[]]$k.Key
    # customKeyIdentifier defaults to the thumbprint (keycredential docs) - stored as the thumbprint's hex
    # text, which the SDK returns base64-decoded (seen on a real tenant). Start/end dates taken from the
    # certificate: an assumption (the docs only say endDateTime defaults to start + 1 year).
    $cki = if ($k.CustomKeyIdentifier) { [byte[]]$k.CustomKeyIdentifier } else { [Convert]::FromBase64String($c.Thumbprint) }
    [pscustomobject]@{ KeyId = $id; CustomKeyIdentifier = $cki; DisplayName = $k.DisplayName; Type = $k.Type; Usage = $k.Usage; Key = $null; StartDateTime = $c.NotBefore.ToUniversalTime(); EndDateTime = $c.NotAfter.ToUniversalTime() }
  }
  $a.KeyCredentials = @($new)
}
function global:Get-MgApplicationOwner {
  [CmdletBinding()] param([string]$ApplicationId)
  Enter-Fake $PSCmdlet 'Get-MgApplicationOwner'
  foreach ($o in @($global:FakeTenant.Owners[$ApplicationId])) { if ($o) { [pscustomobject]@{ Id = $o } } }
}
function global:Get-MgServicePrincipal {
  [CmdletBinding()] param([string]$Filter)
  Enter-Fake $PSCmdlet 'Get-MgServicePrincipal'
  $f = Parse-Filter $Filter
  if ($f.Field -eq 'appId' -and $f.Value -eq $global:FakeGraphAppId) { return $global:FakeTenant.GraphServicePrincipal }
  $global:FakeTenant.ServicePrincipals | Where-Object { $_.($f.Field) -eq $f.Value }
}
function global:New-MgServicePrincipal {
  [CmdletBinding()] param([string]$AppId)
  Enter-Fake $PSCmdlet 'New-MgServicePrincipal'
  if (-not ($global:FakeTenant.Applications | Where-Object { $_.AppId -eq $AppId })) { $PSCmdlet.ThrowTerminatingError((Fake-Error "The appId '$AppId' of the service principal does not reference a valid application object." 'Request_BadRequest' 'InvalidArgument')) }
  $sp = [pscustomobject]@{ Id = (Next-Id '5e7a1ce0'); AppId = $AppId }
  $global:FakeTenant.ServicePrincipals.Add($sp)
  $sp
}
function global:Get-MgServicePrincipalAppRoleAssignment {
  [CmdletBinding()] param([string]$ServicePrincipalId)
  Enter-Fake $PSCmdlet 'Get-MgServicePrincipalAppRoleAssignment'
  $global:FakeTenant.AppRoleAssignments | Where-Object { $_.PrincipalId -eq $ServicePrincipalId }
}

# --- Exchange: RBAC for Applications --------------------------------------------------------------
function global:Get-ServicePrincipal {
  [CmdletBinding()] param([string]$Identity)
  Enter-Fake $PSCmdlet 'Get-ServicePrincipal'
  $sp = $global:FakeTenant.ExchangeServicePrincipals | Where-Object { $_.AppId -eq $Identity -or $_.ObjectId -eq $Identity }
  if (-not $sp) { $PSCmdlet.WriteError((Fake-Error "The operation couldn't be performed because object '$Identity' couldn't be found." 'ManagementObjectNotFoundException' 'ObjectNotFound' $Identity)); return }
  $sp
}
function global:New-ServicePrincipal {
  [CmdletBinding()] param([string]$AppId, [string]$ObjectId, [string]$DisplayName)
  Enter-Fake $PSCmdlet 'New-ServicePrincipal'
  if (-not ($global:FakeTenant.ServicePrincipals | Where-Object { $_.Id -eq $ObjectId -and $_.AppId -eq $AppId })) {
    $PSCmdlet.ThrowTerminatingError((Fake-Error "The service principal with ObjectId $ObjectId and AppId $AppId was not found in Microsoft Entra ID." 'ADOperationException' 'ObjectNotFound'))
  }
  $sp = [pscustomobject]@{ AppId = $AppId; ObjectId = $ObjectId; DisplayName = $DisplayName; Identity = $ObjectId }
  $global:FakeTenant.ExchangeServicePrincipals.Add($sp)
  $sp
}
function global:Get-ManagementScope {
  [CmdletBinding()] param([string]$Identity)
  Enter-Fake $PSCmdlet 'Get-ManagementScope'
  $s = $global:FakeTenant.Scopes[$Identity]
  if (-not $s) { $PSCmdlet.WriteError((Fake-Error "The operation couldn't be performed because object '$Identity' couldn't be found." 'ManagementObjectNotFoundException' 'ObjectNotFound' $Identity)); return }
  $s
}
function global:New-ManagementScope {
  [CmdletBinding()] param([string]$Name, [string]$RecipientRestrictionFilter)
  Enter-Fake $PSCmdlet 'New-ManagementScope'
  if ($global:FakeTenant.Scopes.Contains($Name)) { $PSCmdlet.ThrowTerminatingError((Fake-Error "The management scope '$Name' already exists." 'ADObjectAlreadyExistsException' 'ResourceExists')) }
  $s = [pscustomobject]@{ Name = $Name; ScopeRestrictionType = 'RecipientScope'; Exclusive = $false; RecipientRoot = $null; RecipientFilter = $RecipientRestrictionFilter }
  $global:FakeTenant.Scopes[$Name] = $s
  $s
}
function global:Set-ManagementScope {
  [CmdletBinding()] param([string]$Identity, [string]$RecipientRestrictionFilter)
  Enter-Fake $PSCmdlet 'Set-ManagementScope'
  $global:FakeTenant.Scopes[$Identity].RecipientFilter = $RecipientRestrictionFilter
}
function global:Get-ManagementRoleAssignment {
  [CmdletBinding()] param([string]$Role)
  Enter-Fake $PSCmdlet 'Get-ManagementRoleAssignment'
  $global:FakeTenant.RoleAssignments | Where-Object { -not $Role -or $_.Role -eq $Role }
}
function global:New-ManagementRoleAssignment {
  [CmdletBinding()] param([string]$App, [string]$Role, [string]$CustomResourceScope)
  Enter-Fake $PSCmdlet 'New-ManagementRoleAssignment'
  # -App takes the ObjectID, AppID or DisplayName of the Exchange service principal (application-rbac docs)
  $sp = $global:FakeTenant.ExchangeServicePrincipals | Where-Object { $_.AppId -eq $App -or $_.ObjectId -eq $App -or $_.DisplayName -eq $App } | Select-Object -First 1
  if (-not $sp) { $PSCmdlet.ThrowTerminatingError((Fake-Error "The service principal '$App' wasn't found. Run New-ServicePrincipal first." 'ManagementObjectNotFoundException' 'ObjectNotFound')) }
  if ($CustomResourceScope -and -not $global:FakeTenant.Scopes.Contains($CustomResourceScope)) { $PSCmdlet.ThrowTerminatingError((Fake-Error "The management scope '$CustomResourceScope' couldn't be found." 'ManagementObjectNotFoundException' 'ObjectNotFound')) }
  $a = [pscustomobject]@{ Name = "$Role-$($sp.ObjectId)"; Role = $Role; AssignmentMethod = 'Direct'; RoleAssignee = $sp.ObjectId; RoleAssigneeName = $sp.ObjectId; RoleAssigneeType = 'ServicePrincipal'; CustomResourceScope = $CustomResourceScope; RecipientWriteScope = $(if ($CustomResourceScope) { 'CustomRecipientScope' } else { 'Organization' }); Enabled = $true }
  $global:FakeTenant.RoleAssignments.Add($a)
  $a
}
function global:Test-ServicePrincipalAuthorization {
  [CmdletBinding()] param([string]$Identity, [string]$Resource)
  Enter-Fake $PSCmdlet 'Test-ServicePrincipalAuthorization'
  $sp = $global:FakeTenant.ExchangeServicePrincipals | Where-Object { $_.AppId -eq $Identity -or $_.ObjectId -eq $Identity }
  if (-not $sp) { return }
  # -Resource: the docs list Name, DN, Canonical DN, GUID; an email address also resolves
  $mbx = $global:FakeTenant.Mailboxes[$Resource.ToLowerInvariant()]
  $byAddress = [bool]$mbx
  if (-not $mbx) { $mbx = $global:FakeTenant.Mailboxes.Values | Where-Object { $_.Guid -eq $Resource } | Select-Object -First 1 }
  if ($global:FakeTenant.StaleScopeTests -gt 0) { $global:FakeTenant.StaleScopeTests-- }
  $echo = $global:FakeTenant.LastScopeTestInScope
  $anyIn = $false
  foreach ($a in ($global:FakeTenant.RoleAssignments | Where-Object { $_.RoleAssignee -eq $sp.ObjectId })) {
    $inScope = $false
    if (-not $a.CustomResourceScope) { $inScope = [bool]$mbx }
    # The test command bypasses Exchange's permission cache (application-rbac docs, Limitations), so the
    # tenant's PropagationPending flag (real API calls still refused) does not affect it.
    elseif ($global:FakeTenant.StaleScopeTests -gt 0) { $inScope = [bool]$mbx } # a just-changed scope not applied yet
    # Confirmed on a real tenant: a mailbox outside a correct scope is reported in scope when given by
    # email address, and correctly out of scope when given by GUID (the documented form the script uses)
    elseif ($byAddress -and $global:FakeTenant.EmailResourceUnreliable) { $inScope = $true }
    elseif ($mbx) {
      $filter = $global:FakeTenant.Scopes[$a.CustomResourceScope].RecipientFilter
      if ($filter -match "ExternalDirectoryObjectId -eq '([^']+)'") { $inScope = $Matches[1] -eq $mbx.ExternalDirectoryObjectId }
    }
    if ($a.CustomResourceScope -and $mbx -and ($global:FakeTenant.ScopeTestAlwaysInScope -or ($global:FakeTenant.ScopeTestEchoesPrevious -and $echo))) { $inScope = $true }
    $anyIn = $anyIn -or $inScope
    [pscustomobject]@{ RoleName = $a.Role; GrantedPermissions = $a.Role.Replace('Application ', ''); AllowedResourceScope = $(if ($a.CustomResourceScope) { $a.CustomResourceScope } else { 'Organization' }); ScopeType = $a.RecipientWriteScope; InScope = $inScope }
  }
  $global:FakeTenant.LastScopeTestInScope = $anyIn
}

# --- Test helpers -----------------------------------------------------------------------------------
<# Pre-creates what an earlier, complete run would have left behind. #>
function Add-FakeHalleySetup {
  param([string]$Mailbox = 'halley@church.org', [string]$AppName = 'Halley Mail', [byte[]]$CertBytes)
  $t = $global:FakeTenant
  $null = New-Mailbox -Shared -Name 'Halley' -DisplayName 'Halley' -PrimarySmtpAddress $Mailbox
  $app = New-MgApplication -DisplayName $AppName -SignInAudience 'AzureADMyOrg'
  $sp = New-MgServicePrincipal -AppId $app.AppId
  if ($CertBytes) { Update-MgApplication -ApplicationId $app.Id -KeyCredentials @(@{ Type = 'AsymmetricX509Cert'; Usage = 'Verify'; Key = $CertBytes; DisplayName = 'Halley' }) }
  $null = New-ServicePrincipal -AppId $app.AppId -ObjectId $sp.Id -DisplayName $AppName
  $null = New-ManagementScope -Name 'Halley mailbox only' -RecipientRestrictionFilter "ExternalDirectoryObjectId -eq '$($t.Mailboxes[$Mailbox].ExternalDirectoryObjectId)'"
  foreach ($r in 'Application Mail.ReadWrite', 'Application Mail.Send') { $null = New-ManagementRoleAssignment -App $app.AppId -Role $r -CustomResourceScope 'Halley mailbox only' }
  $t.Calls.Clear()
  return [pscustomobject]@{ App = $app; ServicePrincipal = $sp }
}

function New-TestCertificate([string]$Path, [int]$Days = 730) {
  $rsa = [System.Security.Cryptography.RSA]::Create(2048)
  $req = [System.Security.Cryptography.X509Certificates.CertificateRequest]::new('CN=Halley Mail', $rsa, [System.Security.Cryptography.HashAlgorithmName]::SHA256, [System.Security.Cryptography.RSASignaturePadding]::Pkcs1)
  $cert = $req.CreateSelfSigned([DateTimeOffset]::UtcNow.AddMinutes(-5), [DateTimeOffset]::UtcNow.AddDays($Days))
  $bytes = $cert.Export([System.Security.Cryptography.X509Certificates.X509ContentType]::Cert)
  [System.IO.File]::WriteAllBytes($Path, $bytes)
  return [pscustomobject]@{ Path = $Path; Thumbprint = $cert.Thumbprint; Bytes = $bytes }
}

#Requires -Modules @{ ModuleName = 'Pester'; ModuleVersion = '5.0.0' }
<#
  Runs the real scripts/setup-mail.ps1 against the fake Microsoft 365 tenant in FakeM365.ps1.
    pwsh -c "Invoke-Pester scripts/tests -Output Detailed"
  Set HALLEY_SETUP_REPORT_OUT to a folder to keep the happy-path report (CI feeds it to Halley's
  setup-report checker so the PowerShell and TypeScript sides agree on the format).
#>

BeforeAll {
  . (Join-Path $PSScriptRoot 'FakeM365.ps1')
  $script:SetupScript = (Resolve-Path (Join-Path $PSScriptRoot '..' 'setup-mail.ps1')).Path
  $script:Cert1 = New-TestCertificate (Join-Path $TestDrive 'halley-mail.cer')
  $script:Cert2 = New-TestCertificate (Join-Path $TestDrive 'halley-mail-2.cer')

  function Invoke-Setup([hashtable]$Params = @{}) {
    $logDir = Join-Path $TestDrive ([guid]::NewGuid().ToString('n'))
    $p = @{ Mailbox = 'halley@church.org'; CanaryMailbox = 'office@church.org'; CertificatePath = $script:Cert1.Path; LogDirectory = $logDir; Yes = $true }
    foreach ($k in $Params.Keys) { $p[$k] = $Params[$k] }
    $global:LASTEXITCODE = 0
    $output = & $script:SetupScript @p *>&1 | Out-String
    $exit = $global:LASTEXITCODE
    $json = Get-ChildItem -Path $logDir -Filter 'halley-mail-setup-*.json' -ErrorAction SilentlyContinue | Select-Object -First 1
    $log = Get-ChildItem -Path $logDir -Filter 'halley-mail-setup-*.log' -ErrorAction SilentlyContinue | Select-Object -First 1
    [pscustomobject]@{
      ExitCode = $exit
      Output = $output
      Report = if ($json) { Get-Content $json.FullName -Raw | ConvertFrom-Json } else { $null }
      ReportPath = $json.FullName
      LogPath = $log.FullName
    }
  }
  function Get-Step($report, [string]$name) { $report.steps | Where-Object { $_.step -eq $name } | Select-Object -Last 1 }
  function Get-Statuses($report) { @($report.steps | ForEach-Object { $_.status }) }

  # Pester can only mock commands that exist; PowerShell 7.4+ may lack PowerShellGet (Install-Module)
  # and older versions lack PSResourceGet (Install-PSResource). Stub whichever is missing.
  if (-not (Get-Command Install-Module -ErrorAction SilentlyContinue)) { function global:Install-Module { param([Parameter(Position = 0)][string]$Name, [string]$Scope, [switch]$Force, [switch]$AllowClobber) } }
  if (-not (Get-Command Install-PSResource -ErrorAction SilentlyContinue)) { function global:Install-PSResource { param([string]$Name, [string]$Scope, [switch]$TrustRepository, [switch]$Quiet) } }

  # Modules listed here are "not installed" until an install mock adds them to $global:Installed
  $global:MissingModules = @()
  $global:Installed = @()
  Mock Get-Module {
    if ("$Name" -in $global:MissingModules -and "$Name" -notin $global:Installed) { return }
    [pscustomobject]@{ Name = "$Name"; Version = [version]'2.25.0'; ModuleBase = "/fake/modules/$Name" }
  } -ParameterFilter { $ListAvailable }
  # Modules loaded in the session (not -ListAvailable): Az only when a test says Cloud Shell's profile ran
  $global:PreloadedAz = $false
  Mock Get-Module { if ($global:PreloadedAz) { [pscustomobject]@{ Name = 'Az.Accounts'; Version = [version]'4.0.0' } } } -ParameterFilter { -not $ListAvailable }
  Mock Import-Module { } -ParameterFilter { "$Name" -match '^(ExchangeOnlineManagement|Microsoft\.Graph\.)' }
  Mock Install-Module { $global:Installed += "$Name" }
  Mock Install-PSResource { $global:Installed += "$Name" }
  Mock Start-Sleep { }
  Mock Read-Host { 'n' }
}

Describe 'setup-mail.ps1' {
  BeforeEach {
    $null = New-FakeTenant
    $global:MissingModules = @()
    $global:Installed = @()
  }

  It 'installs a missing module with whichever installer this PowerShell has' {
    $global:MissingModules = @('ExchangeOnlineManagement')
    $r = Invoke-Setup
    $r.ExitCode | Should -Be 0
    $global:Installed | Should -Be @('ExchangeOnlineManagement')
    (Get-Step $r.Report 'Modules').status | Should -Be 'OK'
  }

  It 'stops with a clear error when the admin declines to install a missing module' {
    $global:MissingModules = @('Microsoft.Graph.Applications')
    $r = Invoke-Setup @{ Yes = $false }
    $r.ExitCode | Should -Be 1
    $r.Report.outcome | Should -Be 'aborted'
    (Get-Step $r.Report 'Modules').detail | Should -Match 'Microsoft.Graph.Applications is required'
    $global:FakeTenant.Calls | Should -Not -Contain 'Connect-MgGraph'
  }

  It 'parses without errors' {
    $tokens = $null; $errors = $null
    $null = [System.Management.Automation.Language.Parser]::ParseFile($script:SetupScript, [ref]$tokens, [ref]$errors)
    $errors | Should -BeNullOrEmpty
  }

  It 'sets up a fresh tenant end to end and writes a report and transcript' {
    $r = Invoke-Setup
    $r.ExitCode | Should -Be 0
    $rep = $r.Report
    $rep.format | Should -Be 'halley-mail-setup'
    $rep.version | Should -Be 1
    $rep.outcome | Should -Be 'warnings' # the new app has no owners yet
    foreach ($s in 'Shared mailbox', 'App registration', 'Enterprise app', 'Certificate', 'Exchange service principal', 'Management scope', 'Application Mail.ReadWrite', 'Application Mail.Send', 'RejectDirectSend') {
      (Get-Step $rep $s).status | Should -Be 'CHANGED' -Because $s
    }
    (Get-Step $rep 'Scope: Halley mailbox').status | Should -Be 'OK'
    (Get-Step $rep 'Scope: office@church.org').status | Should -Be 'OK'
    (Get-Step $rep 'Entra Mail permissions').status | Should -Be 'OK'
    (Get-Step $rep 'App owners').status | Should -Be 'WARN'

    # the tenant ends up as intended
    $t = $global:FakeTenant
    $mbx = $t.Mailboxes['halley@church.org']
    $mbx.RecipientTypeDetails | Should -Be 'SharedMailbox'
    $t.Applications.Count | Should -Be 1
    $app = $t.Applications[0]
    $app.KeyCredentials.Count | Should -Be 1
    [Convert]::ToBase64String($app.KeyCredentials[0].CustomKeyIdentifier) | Should -Be $script:Cert1.Thumbprint
    $t.Scopes['Halley mailbox only'].RecipientFilter | Should -Be "ExternalDirectoryObjectId -eq '$($mbx.ExternalDirectoryObjectId)'"
    @($t.RoleAssignments | Where-Object { $_.CustomResourceScope -eq 'Halley mailbox only' }).Count | Should -Be 2
    $t.RejectDirectSend | Should -BeTrue

    # the report carries what Halley and a helper need
    $rep.tenantId | Should -Be $t.TenantId
    $rep.signedInAs | Should -Be 'admin@church.org'
    $rep.appId | Should -Be $app.AppId
    $rep.mailboxObjectId | Should -Be $mbx.ExternalDirectoryObjectId
    $rep.certificate.thumbprint | Should -Be $script:Cert1.Thumbprint
    $rep.appCertificates[0].thumbprint | Should -Be $script:Cert1.Thumbprint
    $rep.appCertificates[0].endDateTime | Should -Not -BeNullOrEmpty
    $rep.managementScope.filter | Should -Match $mbx.ExternalDirectoryObjectId
    @($rep.roleAssignments).Count | Should -Be 2
    @($rep.entraMailPermissions).Count | Should -Be 0
    $rep.scopeTests.own | Should -BeTrue
    $rep.scopeTests.canary | Should -BeFalse
    @($rep.scopeTests.ownRaw).Count | Should -Be 2
    $rep.rejectDirectSend | Should -BeTrue
    $rep.environment.psVersion | Should -Not -BeNullOrEmpty
    @($rep.environment.modules).Count | Should -Be 3
    $rep.environment.graphContext.tenantId | Should -Be $t.TenantId
    $rep.finishedAt | Should -Not -BeNullOrEmpty

    $r.LogPath | Should -Exist
    Get-Content $r.LogPath -Raw | Should -Match 'Management scope'
    $r.Output | Should -Match ([regex]::Escape("App (client) ID:    $($app.AppId)"))

    if ($env:HALLEY_SETUP_REPORT_OUT) {
      New-Item -ItemType Directory -Force -Path $env:HALLEY_SETUP_REPORT_OUT | Out-Null
      Copy-Item $r.ReportPath (Join-Path $env:HALLEY_SETUP_REPORT_OUT 'fresh-tenant.json')
    }
  }

  It 'changes nothing when run again' {
    $null = Invoke-Setup
    $global:FakeTenant.Calls.Clear()
    $r = Invoke-Setup
    $r.ExitCode | Should -Be 0
    Get-Statuses $r.Report | Should -Not -Contain 'CHANGED'
    @($global:FakeTenant.Calls | Where-Object { $_ -match '^(New|Set|Update)-' }) | Should -BeNullOrEmpty
    $global:FakeTenant.Applications.Count | Should -Be 1
    $global:FakeTenant.RoleAssignments.Count | Should -Be 2
    $global:FakeTenant.Applications[0].KeyCredentials.Count | Should -Be 1
  }

  It 'adds a new certificate and keeps the old one (rotation)' {
    $null = Invoke-Setup
    $r = Invoke-Setup @{ CertificatePath = $script:Cert2.Path }
    $r.ExitCode | Should -Be 0
    (Get-Step $r.Report 'Certificate').status | Should -Be 'CHANGED'
    (Get-Step $r.Report 'Certificate').detail | Should -Match 'Older certificates were kept'
    $thumbs = @($r.Report.appCertificates | ForEach-Object { $_.thumbprint })
    $thumbs | Should -Contain $script:Cert1.Thumbprint
    $thumbs | Should -Contain $script:Cert2.Thumbprint
  }

  It 'refuses to add a certificate when the existing certificates'' key data cannot be read (nothing removed)' {
    $null = Invoke-Setup
    $global:FakeTenant.KeyBytes.Clear() # e.g. Graph returned keyCredentials without key bytes
    $global:FakeTenant.Calls.Clear()
    $r = Invoke-Setup @{ CertificatePath = $script:Cert2.Path }
    $r.ExitCode | Should -Be 1
    (Get-Step $r.Report 'Certificate').status | Should -Be 'FAIL'
    (Get-Step $r.Report 'Certificate').detail | Should -Match 'would remove them'
    @($global:FakeTenant.Applications[0].KeyCredentials).Count | Should -Be 1
    $global:FakeTenant.Calls | Should -Not -Contain 'Update-MgApplication'
  }

  It 'recognises an uploaded certificate by its real customKeyIdentifier encoding and removes duplicate entries' {
    $null = Invoke-Setup
    # an earlier version of the script uploaded the same certificate twice
    $app = $global:FakeTenant.Applications[0]
    $dup = $app.KeyCredentials[0].PSObject.Copy(); $dup.KeyId = [guid]::NewGuid().ToString()
    $global:FakeTenant.KeyBytes[$dup.KeyId] = $global:FakeTenant.KeyBytes[$app.KeyCredentials[0].KeyId]
    $app.KeyCredentials = @($app.KeyCredentials[0], $dup)
    $r = Invoke-Setup
    (Get-Step $r.Report 'Certificate').status | Should -Be 'CHANGED'
    (Get-Step $r.Report 'Certificate').detail | Should -Match 'already uploaded. Removed 1 duplicate certificate entry'
    @($app.KeyCredentials).Count | Should -Be 1
    @($r.Report.appCertificates | ForEach-Object { $_.thumbprint }) | Should -Be @($script:Cert1.Thumbprint)
    $global:FakeTenant.Calls.Clear()
    (Get-Step (Invoke-Setup).Report 'Certificate').status | Should -Be 'OK'
  }

  It 'waits for a new mailbox directory id and stops (without an empty scope filter) if it never comes' {
    $null = New-FakeTenant -Mailboxes @('office@church.org', 'halley@church.org')
    $global:FakeTenant.Mailboxes['halley@church.org'].ExternalDirectoryObjectId = ''
    $r = Invoke-Setup
    $r.ExitCode | Should -Be 1
    (Get-Step $r.Report 'Shared mailbox').detail | Should -Match 'no directory object id yet'
    $global:FakeTenant.Calls | Should -Not -Contain 'New-ManagementScope'
    Should -Invoke Start-Sleep -ParameterFilter { $Seconds -eq 5 } -Times 24 -Exactly
  }

  It 're-tests the scope while a change made in this run is still applying, then passes' {
    $null = Add-FakeHalleySetup -CertBytes $script:Cert1.Bytes
    $global:FakeTenant.Scopes['Halley mailbox only'].RecipientFilter = "ExternalDirectoryObjectId -eq ''"
    $global:FakeTenant.StaleScopeTests = 5 # two calls per attempt (canary, then Halley): attempts 1-2 see the old scope
    $r = Invoke-Setup
    (Get-Step $r.Report 'Management scope').status | Should -Be 'CHANGED'
    (Get-Step $r.Report 'Scope: office@church.org').status | Should -Be 'OK'
    $r.Report.scopeTests.attempts | Should -Be 3
    $r.ExitCode | Should -Be 0
  }

  It 'tests the scope by mailbox GUID (documented form), not by email address, and records who the filter covers' {
    $null = Add-FakeHalleySetup -CertBytes $script:Cert1.Bytes
    $global:FakeTenant.EmailResourceUnreliable = $true # as seen on a real tenant
    $r = Invoke-Setup
    (Get-Step $r.Report 'Scope: office@church.org').status | Should -Be 'OK'
    (Get-Step $r.Report 'Scope filter').detail | Should -Be 'Covers only halley@church.org'
    @($r.Report.scopeTests.filterMatches) | Should -Be @('halley@church.org')
    $r.Report.scopeTests.resources.canary | Should -Be $global:FakeTenant.Mailboxes['office@church.org'].Guid
    $r.ExitCode | Should -Be 0
  }

  It 'tests the canary before the Halley mailbox, so a repeated in-scope answer cannot leak onto it' {
    $null = Add-FakeHalleySetup -CertBytes $script:Cert1.Bytes
    $global:FakeTenant.ScopeTestEchoesPrevious = $true
    $r = Invoke-Setup
    (Get-Step $r.Report 'Scope: office@church.org').status | Should -Be 'OK'
    (Get-Step $r.Report 'Scope: Halley mailbox').status | Should -Be 'OK'
    $r.ExitCode | Should -Be 0
  }

  It 'warns, not fails, when the scope test contradicts a scope filter that covers only the Halley mailbox' {
    $null = Add-FakeHalleySetup -CertBytes $script:Cert1.Bytes
    $global:FakeTenant.ScopeTestAlwaysInScope = $true
    $r = Invoke-Setup
    $s = Get-Step $r.Report 'Scope: office@church.org'
    $s.status | Should -Be 'WARN'
    $s.detail | Should -Match 'Test connection'
    $r.Report.scopeTests.canaryContradicted | Should -BeTrue
    @($r.Report.scopeTests.firstCanaryRaw).Count | Should -Be 2
    Should -Invoke Start-Sleep -ParameterFilter { $Seconds -eq 10 } -Times 1 -Exactly
    $r.ExitCode | Should -Be 0
  }

  It 'still fails when another role assignment reaches the canary' {
    $null = Add-FakeHalleySetup -CertBytes $script:Cert1.Bytes
    $global:FakeTenant.ScopeTestAlwaysInScope = $true
    $sp = $global:FakeTenant.ExchangeServicePrincipals[0]
    $null = New-ManagementRoleAssignment -App $sp.AppId -Role 'Application Mail.Read'
    $r = Invoke-Setup
    (Get-Step $r.Report 'Scope: office@church.org').status | Should -Be 'FAIL'
    $r.Report.scopeTests.canaryContradicted | Should -BeFalse
  }

  It 'fails when the scope filter covers more than the Halley mailbox' {
    $null = Add-FakeHalleySetup -CertBytes $script:Cert1.Bytes
    $global:FakeTenant.Mailboxes['office@church.org'].ExternalDirectoryObjectId = $global:FakeTenant.Mailboxes['halley@church.org'].ExternalDirectoryObjectId
    $r = Invoke-Setup
    (Get-Step $r.Report 'Scope filter').status | Should -Be 'FAIL'
    (Get-Step $r.Report 'Scope filter').detail | Should -Match 'covers: (office@church.org, halley@church.org|halley@church.org, office@church.org)'
  }

  It 'fails when the app has tenant-wide Mail permissions in Entra' {
    $existing = Add-FakeHalleySetup -CertBytes $script:Cert1.Bytes
    $global:FakeTenant.AppRoleAssignments.Add([pscustomobject]@{ PrincipalId = $existing.ServicePrincipal.Id; ResourceId = 'sp-graph'; AppRoleId = 'e2a3a72e-5f79-4c64-b1b1-878b674786c9' })
    $r = Invoke-Setup
    $r.ExitCode | Should -Be 1
    $r.Report.outcome | Should -Be 'failed'
    @($r.Report.entraMailPermissions) | Should -Contain 'Mail.ReadWrite'
    (Get-Step $r.Report 'Entra Mail permissions').status | Should -Be 'FAIL'
  }

  It 'fails when an unscoped role assignment lets the app reach the canary mailbox' {
    $existing = Add-FakeHalleySetup -CertBytes $script:Cert1.Bytes
    $global:FakeTenant.RoleAssignments.Add([pscustomobject]@{ Name = 'Mail.Read-everyone'; Role = 'Application Mail.Read'; RoleAssignee = $existing.ServicePrincipal.Id; RoleAssigneeName = $existing.ServicePrincipal.Id; CustomResourceScope = $null; RecipientWriteScope = 'Organization'; Enabled = $true })
    $r = Invoke-Setup
    $r.ExitCode | Should -Be 1
    $r.Report.scopeTests.canary | Should -BeTrue
    (Get-Step $r.Report 'Scope: office@church.org').status | Should -Be 'FAIL'
    (Get-Step $r.Report 'Scope: office@church.org').detail | Should -Match 'Application Mail.Read \(Organization\)'
    @($r.Report.scopeTests.canaryRaw | Where-Object { $_.inScope }).Count | Should -Be 1
  }

  It 'fails when a Mail role is granted with a different scope' {
    $existing = Add-FakeHalleySetup -CertBytes $script:Cert1.Bytes
    $null = New-ManagementScope -Name 'Old scope' -RecipientRestrictionFilter "Department -eq 'Office'"
    ($global:FakeTenant.RoleAssignments | Where-Object { $_.Role -eq 'Application Mail.Send' }).CustomResourceScope = 'Old scope'
    $r = Invoke-Setup
    $r.ExitCode | Should -Be 1
    (Get-Step $r.Report 'Application Mail.Send').status | Should -Be 'FAIL'
    (Get-Step $r.Report 'Application Mail.Send').detail | Should -Match 'scope=Old scope'
  }

  It 'stops at a sign-in failure but still writes the report (with the service response) and the transcript' {
    $global:FakeTenant.Fail['Connect-MgGraph'] = @{ Message = 'AADSTS50076: Due to a configuration change made by your administrator, you must use multi-factor authentication.'; ErrorId = 'AADSTS50076'; Category = 'AuthenticationError' }
    $r = Invoke-Setup
    $r.ExitCode | Should -Be 1
    $r.Report.outcome | Should -Be 'aborted'
    $r.Report.error.message | Should -Match 'AADSTS50076'
    $r.Report.error.stack | Should -Not -BeNullOrEmpty
    (Get-Step $r.Report 'Sign in to Microsoft Graph').status | Should -Be 'FAIL'
    Get-Step $r.Report 'Shared mailbox' | Should -BeNullOrEmpty
    $r.LogPath | Should -Exist
    $r.Output | Should -Match 'Setup stopped'
    $global:FakeTenant.Calls | Should -Not -Contain 'New-Mailbox'
  }

  It 'records a failing step with its error details and still runs the steps after it' {
    $null = Add-FakeHalleySetup -CertBytes $script:Cert1.Bytes
    $global:FakeTenant.Fail['Get-ManagementScope'] = @{ Message = "Access denied. The user doesn't have the Organization Management role."; ErrorId = 'AccessDenied'; Category = 'PermissionDenied' }
    $r = Invoke-Setup
    $r.ExitCode | Should -Be 1
    $r.Report.outcome | Should -Be 'failed'
    $step = Get-Step $r.Report 'Management scope'
    $step.status | Should -Be 'FAIL'
    $step.error.message | Should -Match 'Access denied'
    $step.error.response | Should -Match 'req-Get-ManagementScope'
    $step.error.errorId | Should -Not -BeNullOrEmpty
    $step.error.stack | Should -Not -BeNullOrEmpty
    (Get-Step $r.Report 'RejectDirectSend').status | Should -Be 'CHANGED'
    (Get-Step $r.Report 'Inbox rules').status | Should -Be 'OK'
  }

  It 'explains a module library clash and says to start a fresh session' {
    $global:FakeTenant.Fail['Get-Mailbox'] = @{ Message = "Could not load file or assembly 'Microsoft.OData.Core, Version=7.22.0.0, Culture=neutral, PublicKeyToken=31bf3856ad364e35'. The located assembly's manifest definition does not match the assembly reference. (0x80131040)"; ErrorId = 'System.IO.FileLoadException'; Category = 'NotSpecified' }
    $r = Invoke-Setup
    $r.ExitCode | Should -Be 1
    (Get-Step $r.Report 'Shared mailbox').detail | Should -Match 'Run the script in a clean process'
    $r.Report.error.hint | Should -Match ([regex]::Escape('pwsh -NoProfile -File ./setup-mail.ps1'))
    $r.Output | Should -Match 'NoProfile'
  }

  It 'warns up front when Az modules are already loaded (Azure Cloud Shell profile)' {
    $global:PreloadedAz = $true
    try { $r = Invoke-Setup } finally { $global:PreloadedAz = $false }
    $step = Get-Step $r.Report 'Clean session'
    $step.status | Should -Be 'WARN'
    $step.detail | Should -Match 'Az.Accounts 4.0.0'
    $step.detail | Should -Match 'pwsh -NoProfile -File'
    @($r.Report.environment.preloadedModules) | Should -Contain 'Az.Accounts 4.0.0'
    (Get-Step (Invoke-Setup).Report 'Clean session') | Should -BeNullOrEmpty
  }

  It 'stops before creating anything when the mailbox domain is not an accepted domain, and lists the accepted ones' {
    $r = Invoke-Setup @{ Mailbox = 'halley.ai@ministries.church.org' }
    $r.ExitCode | Should -Be 1
    $r.Report.outcome | Should -Be 'aborted'
    $step = Get-Step $r.Report 'Mailbox domain'
    $step.status | Should -Be 'FAIL'
    $step.detail | Should -Match 'ministries.church.org is not an accepted domain'
    $step.detail | Should -Match 'Accepted domains: church.org, church.onmicrosoft.com'
    @($r.Report.acceptedDomains) | Should -Contain 'church.org'
    $global:FakeTenant.Calls | Should -Not -Contain 'New-Mailbox'
  }

  It "strips the Exchange module's '||' prefix from error messages" {
    $global:FakeTenant.AcceptedDomains = @() # domain list unavailable: New-Mailbox raises its own error
    $r = Invoke-Setup
    (Get-Step $r.Report 'Shared mailbox').detail | Should -Match "^You can't use the domain church.org"
  }

  It 'stops when Exchange and Graph are signed in to different tenants' {
    $null = New-FakeTenant -ExchangeTenantId '99999999-9999-9999-9999-999999999999'
    $r = Invoke-Setup
    $r.ExitCode | Should -Be 1
    $r.Report.outcome | Should -Be 'aborted'
    @($r.Report.steps | Where-Object { $_.step -eq 'Sign in to Exchange Online' }).Count | Should -Be 1
    (Get-Step $r.Report 'Sign in to Exchange Online').detail | Should -Match '99999999-9999-9999-9999-999999999999'
    $global:FakeTenant.Calls | Should -Not -Contain 'New-Mailbox'
  }

  It 'the scope test ignores the permission cache, and says real access can lag' {
    # Test-ServicePrincipalAuthorization bypasses the cache (learn.microsoft.com/exchange/permissions-exo/application-rbac)
    $null = New-FakeTenant -PropagationPending
    $r = Invoke-Setup
    $r.ExitCode | Should -Be 0
    $r.Report.scopeTests.own | Should -BeTrue
    (Get-Step $r.Report 'Scope: Halley mailbox').detail | Should -Match 'up to 2 hours'
  }

  It 'fails when the scope does not cover the Halley mailbox' {
    $null = Add-FakeHalleySetup -CertBytes $script:Cert1.Bytes
    $global:FakeTenant.Scopes['Halley mailbox only'].RecipientFilter = "ExternalDirectoryObjectId -eq '$($global:FakeTenant.Mailboxes['office@church.org'].ExternalDirectoryObjectId)'"
    $global:FakeTenant.Fail['Set-ManagementScope'] = @{ Message = "Access denied. The user doesn't have the Organization Management role."; ErrorId = 'AccessDenied'; Category = 'PermissionDenied' }
    $r = Invoke-Setup
    $r.ExitCode | Should -Be 1
    (Get-Step $r.Report 'Management scope').status | Should -Be 'FAIL'
    (Get-Step $r.Report 'Scope: Halley mailbox').status | Should -Be 'FAIL'
    (Get-Step $r.Report 'Scope: Halley mailbox').detail | Should -Match 'scope=Halley mailbox only'
    (Get-Step $r.Report 'Scope: office@church.org').status | Should -Be 'FAIL'
  }

  It 'reports Full Access, inbox rules, duplicate app names and a non-shared mailbox' {
    $null = New-FakeTenant -Mailboxes @('office@church.org', 'halley@church.org')
    $null = New-MgApplication -DisplayName 'Halley Mail' -SignInAudience 'AzureADMyOrg'
    $null = New-MgApplication -DisplayName 'Halley Mail' -SignInAudience 'AzureADMyOrg'
    $global:FakeTenant.MailboxPermissions['halley@church.org'] = @('linda@church.org')
    $global:FakeTenant.InboxRules['halley@church.org'] = @('Move newsletters')
    $r = Invoke-Setup
    (Get-Step $r.Report 'Mailbox type').status | Should -Be 'WARN'
    (Get-Step $r.Report 'Duplicate apps').detail | Should -Match '2 apps are named'
    (Get-Step $r.Report 'App registration').status | Should -Be 'OK'
    @($r.Report.fullAccess) | Should -Be @('linda@church.org')
    $r.Report.inboxRules[0].name | Should -Be 'Move newsletters'
    (Get-Step $r.Report 'Full Access').status | Should -Be 'WARN'
    (Get-Step $r.Report 'Inbox rules').status | Should -Be 'WARN'
  }

  It 'asks before turning on RejectDirectSend and respects no' {
    $r = Invoke-Setup @{ Yes = $false }
    Should -Invoke Read-Host -Times 1 -Exactly
    (Get-Step $r.Report 'RejectDirectSend').detail | Should -Be 'Left off'
    $global:FakeTenant.RejectDirectSend | Should -BeFalse
    $r.Report.rejectDirectSend | Should -BeFalse
  }

  It 'skips RejectDirectSend on request' {
    $r = Invoke-Setup @{ SkipRejectDirectSend = $true }
    (Get-Step $r.Report 'RejectDirectSend').detail | Should -Be 'Skipped by request'
    $global:FakeTenant.Calls | Should -Not -Contain 'Set-OrganizationConfig'
  }

  It 'warns and carries on when the certificate file is missing' {
    $r = Invoke-Setup @{ CertificatePath = (Join-Path $TestDrive 'nope.cer') }
    $r.ExitCode | Should -Be 0
    (Get-Step $r.Report 'Certificate').status | Should -Be 'WARN'
    @($r.Report.appCertificates).Count | Should -Be 0
    (Get-Step $r.Report 'Application Mail.Send').status | Should -Be 'CHANGED'
  }
}

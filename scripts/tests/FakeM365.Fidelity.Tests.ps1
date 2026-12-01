#Requires -Modules @{ ModuleName = 'Pester'; ModuleVersion = '5.0.0' }
<#
  Fidelity tests for the fake in FakeM365.ps1: does it behave like the real Microsoft 365 cmdlets?

  Two kinds of evidence, neither needing a tenant:

  1. The real modules' own metadata (Describe 'against the installed modules'). CI installs
     Microsoft.Graph.Authentication, Microsoft.Graph.Applications and ExchangeOnlineManagement.
     Every M365 command setup-mail.ps1 calls, with every parameter it passes, must exist on the
     real cmdlet; the fake must declare the same parameters with compatible kinds (switch vs value);
     Graph output types must have the properties the script reads, with the types the fake returns.
     The Exchange cmdlets that only exist after Connect-ExchangeOnline (New-ManagementRoleAssignment
     and friends) are not in the offline module, so for those this part is skipped and part 2
     applies. Skipped automatically when the modules are not installed (set HALLEY_REQUIRE_REAL_MODULES
     to fail instead, as CI does).

  2. Microsoft's documentation (Describe 'against Microsoft documentation'). Each test quotes the
     documented behaviour or example output and links the page, then checks the fake agrees.
#>

BeforeDiscovery {
  $script:HaveRealModules = [bool](Get-Module -ListAvailable Microsoft.Graph.Applications) -and [bool](Get-Module -ListAvailable ExchangeOnlineManagement)
  if (-not $script:HaveRealModules -and $env:HALLEY_REQUIRE_REAL_MODULES) { throw 'HALLEY_REQUIRE_REAL_MODULES is set but Microsoft.Graph.Applications / ExchangeOnlineManagement are not installed.' }

  # Commands the setup script calls that belong to Microsoft 365 modules
  $setupPath = Join-Path $PSScriptRoot '..' 'setup-mail.ps1'
  $tokens = $null; $errors = $null
  $ast = [System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path $setupPath).Path, [ref]$tokens, [ref]$errors)
  $script:M365Commands = @(
    'Connect-MgGraph', 'Get-MgContext', 'Get-MgApplication', 'New-MgApplication', 'Update-MgApplication', 'Get-MgApplicationOwner',
    'Get-MgServicePrincipal', 'New-MgServicePrincipal', 'Get-MgServicePrincipalAppRoleAssignment',
    'Connect-ExchangeOnline', 'Get-ConnectionInformation', 'Get-Mailbox', 'Get-Recipient', 'Get-AcceptedDomain',
    'New-Mailbox', 'Get-MailboxPermission', 'Get-InboxRule', 'Get-OrganizationConfig', 'Set-OrganizationConfig',
    'Get-ServicePrincipal', 'New-ServicePrincipal', 'Get-ManagementScope', 'New-ManagementScope', 'Set-ManagementScope',
    'Get-ManagementRoleAssignment', 'New-ManagementRoleAssignment', 'Test-ServicePrincipalAuthorization'
  )
  $uses = @{}
  foreach ($c in $ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.CommandAst] }, $true)) {
    $name = $c.GetCommandName()
    if ($name -notin $script:M365Commands) { continue }
    if (-not $uses[$name]) { $uses[$name] = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase) }
    foreach ($e in $c.CommandElements) { if ($e -is [System.Management.Automation.Language.CommandParameterAst]) { $null = $uses[$name].Add($e.ParameterName) } }
  }
  $script:ScriptUses = $uses

  # Offline-available real commands (Graph SDK + the EXO module's own cmdlets)
  $script:OfflineModules = @{
    'Connect-MgGraph' = 'Microsoft.Graph.Authentication'; 'Get-MgContext' = 'Microsoft.Graph.Authentication'
    'Get-MgApplication' = 'Microsoft.Graph.Applications'; 'New-MgApplication' = 'Microsoft.Graph.Applications'; 'Update-MgApplication' = 'Microsoft.Graph.Applications'
    'Get-MgApplicationOwner' = 'Microsoft.Graph.Applications'; 'Get-MgServicePrincipal' = 'Microsoft.Graph.Applications'; 'New-MgServicePrincipal' = 'Microsoft.Graph.Applications'
    'Get-MgServicePrincipalAppRoleAssignment' = 'Microsoft.Graph.Applications'
    'Connect-ExchangeOnline' = 'ExchangeOnlineManagement'; 'Get-ConnectionInformation' = 'ExchangeOnlineManagement'
  }
  $script:UsageCases = @($uses.Keys | Sort-Object | ForEach-Object { @{ Command = $_; Parameters = @($uses[$_]); Module = $script:OfflineModules[$_] } })
  $script:OfflineCases = @($script:OfflineModules.Keys | Sort-Object | ForEach-Object { @{ Command = $_; Module = $script:OfflineModules[$_] } })
}

BeforeAll {
  $script:Common = [System.Management.Automation.Cmdlet]::CommonParameters + [System.Management.Automation.Cmdlet]::OptionalCommonParameters
  function Get-RealCommand([string]$Name, [string]$Module) {
    Import-Module $Module -ErrorAction Stop
    Get-Command -Name $Name -Module $Module -ErrorAction Stop
  }
  function Find-Parameter($command, [string]$name) {
    if ($command.Parameters.ContainsKey($name)) { return $command.Parameters[$name] }
    foreach ($p in $command.Parameters.Values) { if ($p.Aliases -contains $name) { return $p } }
    return $null
  }
  # The Graph SDK's commands are functions too: importing it replaces the fakes in the global scope.
  # Snapshot the fakes' definitions first, and reload the fake after the real-module tests.
  . (Join-Path $PSScriptRoot 'FakeM365.ps1')
  $script:FakeMeta = @{}
  foreach ($n in 'Connect-MgGraph', 'Get-MgContext', 'Get-MgApplication', 'New-MgApplication', 'Update-MgApplication', 'Get-MgApplicationOwner', 'Get-MgServicePrincipal', 'New-MgServicePrincipal', 'Get-MgServicePrincipalAppRoleAssignment', 'Connect-ExchangeOnline', 'Get-ConnectionInformation', 'Get-Mailbox', 'Get-Recipient', 'Get-AcceptedDomain', 'New-Mailbox', 'Get-MailboxPermission', 'Get-InboxRule', 'Get-OrganizationConfig', 'Set-OrganizationConfig', 'Get-ServicePrincipal', 'New-ServicePrincipal', 'Get-ManagementScope', 'New-ManagementScope', 'Set-ManagementScope', 'Get-ManagementRoleAssignment', 'New-ManagementRoleAssignment', 'Test-ServicePrincipalAuthorization') {
    $script:FakeMeta[$n] = Get-Command -Name $n -CommandType Function -ErrorAction Stop
  }
  function Get-FakeCommand([string]$Name) {
    if (-not $script:FakeMeta.ContainsKey($Name)) { throw "FakeM365.ps1 defines no function $Name" }
    return $script:FakeMeta[$Name]
  }
}

Describe 'Fake vs the installed modules' -Skip:(-not $script:HaveRealModules) {
  AfterAll { . (Join-Path $PSScriptRoot 'FakeM365.ps1') }

  Context 'parameters setup-mail.ps1 passes exist on the real cmdlet' {
    It '<Command> accepts -<Parameters>' -ForEach ($script:UsageCases | Where-Object { $_.Module }) {
      $real = Get-RealCommand $Command $Module
      foreach ($p in $Parameters | Where-Object { $_ -notin $script:Common }) {
        Find-Parameter $real $p | Should -Not -BeNullOrEmpty -Because "setup-mail.ps1 passes -$p to $Command"
      }
    }
  }

  Context 'the fake declares the real parameters, with the same kind' {
    It '<Command> (<Module>)' -ForEach $script:OfflineCases {
      $real = Get-RealCommand $Command $Module
      $fake = Get-FakeCommand $Command
      foreach ($fp in @($fake.Parameters.Values) | Where-Object { $_ -and $_.Name -notin $script:Common }) {
        $rp = Find-Parameter $real $fp.Name
        $rp | Should -Not -BeNullOrEmpty -Because "the fake's -$($fp.Name) must exist on the real $Command"
        ($fp.ParameterType -eq [switch]) | Should -Be ($rp.ParameterType -eq [switch]) -Because "-$($fp.Name) is a switch on one side only (fake: $($fp.ParameterType.Name), real: $($rp.ParameterType.Name))"
        if ($rp.ParameterType -eq [string[]] -or $rp.ParameterType.IsArray) {
          ($fp.ParameterType.IsArray -or $fp.ParameterType -eq [object]) | Should -BeTrue -Because "-$($fp.Name) takes an array on the real cmdlet ($($rp.ParameterType.Name))"
        }
      }
    }
  }

  Context 'Graph objects have the properties the script reads, with the types the fake returns' {
    BeforeAll {
      Import-Module Microsoft.Graph.Authentication -ErrorAction Stop
      Import-Module Microsoft.Graph.Applications -ErrorAction Stop
      Import-Module ExchangeOnlineManagement -ErrorAction Stop
      # Model classes live in different assemblies across SDK versions: search every loaded one
      function Find-ModelType([string]$name, [string]$namespacePrefix) {
        foreach ($a in [AppDomain]::CurrentDomain.GetAssemblies()) {
          if ($a.IsDynamic -or $a.GetName().Name -notmatch '^Microsoft\.(Graph|Exchange)') { continue }
          try { $types = $a.GetTypes() } catch [System.Reflection.ReflectionTypeLoadException] { $types = $_.Exception.Types | Where-Object { $_ } }
          $t = $types | Where-Object { $_.Name -eq $name -and $_.IsClass -and $_.Namespace -like "$namespacePrefix*" } | Select-Object -First 1
          if ($t) { return $t }
        }
        $null
      }
      $script:AppType = Find-ModelType 'MicrosoftGraphApplication' 'Microsoft.Graph'
      $script:KeyType = Find-ModelType 'MicrosoftGraphKeyCredential' 'Microsoft.Graph'
      $script:SpType = Find-ModelType 'MicrosoftGraphServicePrincipal' 'Microsoft.Graph'
      $script:AssignmentType = Find-ModelType 'MicrosoftGraphAppRoleAssignment' 'Microsoft.Graph'
      $script:AppRoleType = Find-ModelType 'MicrosoftGraphAppRole' 'Microsoft.Graph'
      $script:AuthContextType = Find-ModelType 'AuthContext' 'Microsoft.Graph'
      $script:ConnInfoType = Find-ModelType 'ConnectionInformation' 'Microsoft.Exchange'
      Write-Host ("Model types: " + (@($script:AppType, $script:KeyType, $script:SpType, $script:AssignmentType, $script:AppRoleType, $script:AuthContextType, $script:ConnInfoType) | ForEach-Object { if ($_) { $_.FullName } else { '(missing)' } }) -join ', ')
    }

    It 'application: Id, AppId, DisplayName, KeyCredentials' {
      $script:AppType | Should -Not -BeNullOrEmpty
      foreach ($p in 'Id', 'AppId', 'DisplayName', 'KeyCredentials') { $script:AppType.GetProperty($p) | Should -Not -BeNullOrEmpty -Because "the script reads `$app.$p" }
    }

    It 'keyCredential: property types match what the fake returns' {
      $k = $script:KeyType
      $k | Should -Not -BeNullOrEmpty
      $k.GetProperty('CustomKeyIdentifier').PropertyType | Should -Be ([byte[]])
      $k.GetProperty('Key').PropertyType | Should -Be ([byte[]])
      $k.GetProperty('EndDateTime').PropertyType | Should -Be ([Nullable[datetime]])
      $k.GetProperty('StartDateTime').PropertyType | Should -Be ([Nullable[datetime]])
      foreach ($p in 'KeyId', 'DisplayName', 'Type', 'Usage') { $k.GetProperty($p) | Should -Not -BeNullOrEmpty }

      # The fake's key credentials carry the same property names and compatible values
      . (Join-Path $PSScriptRoot 'FakeM365.ps1')
      $null = New-FakeTenant
      $cert = New-TestCertificate (Join-Path $TestDrive 'c.cer')
      $s = Add-FakeHalleySetup -CertBytes $cert.Bytes
      $fakeKey = $s.App.KeyCredentials[0]
      foreach ($p in 'CustomKeyIdentifier', 'Key', 'EndDateTime', 'StartDateTime', 'KeyId', 'DisplayName', 'Type', 'Usage') {
        $fakeKey.PSObject.Properties.Name | Should -Contain $p
      }
      $fakeKey.CustomKeyIdentifier | Should -BeOfType [byte]
      $fakeKey.EndDateTime | Should -BeOfType [datetime]
      $keyIdType = $k.GetProperty('KeyId').PropertyType
      { $null = [System.Management.Automation.LanguagePrimitives]::ConvertTo($fakeKey.KeyId, $keyIdType) } | Should -Not -Throw
    }

    It 'service principal and app role assignment: the properties the script reads' {
      foreach ($p in 'Id', 'AppId', 'AppRoles') { $script:SpType.GetProperty($p) | Should -Not -BeNullOrEmpty }
      foreach ($p in 'Id', 'Value') { $script:AppRoleType.GetProperty($p) | Should -Not -BeNullOrEmpty }
      foreach ($p in 'AppRoleId', 'PrincipalId', 'ResourceId') { $script:AssignmentType.GetProperty($p) | Should -Not -BeNullOrEmpty }
    }

    It 'Get-MgContext and Get-ConnectionInformation: the properties the script reads' {
      $script:AuthContextType | Should -Not -BeNullOrEmpty
      foreach ($p in 'Account', 'TenantId', 'Scopes', 'Environment', 'AuthType') { $script:AuthContextType.GetProperty($p) | Should -Not -BeNullOrEmpty -Because "the script reads `$ctx.$p" }
      $script:ConnInfoType | Should -Not -BeNullOrEmpty
      foreach ($p in 'UserPrincipalName', 'TenantID', 'ConnectionUri', 'State') { $script:ConnInfoType.GetProperty($p) | Should -Not -BeNullOrEmpty -Because "the script reads `$conn.$p" }
      # the fake's TenantID has the real type
      . (Join-Path $PSScriptRoot 'FakeM365.ps1')
      $null = New-FakeTenant
      $global:FakeTenant.ExoConnected = $true
      $rt = $script:ConnInfoType.GetProperty('TenantID').PropertyType
      if ($rt.IsGenericType -and $rt.GetGenericTypeDefinition() -eq [System.Nullable[int]].GetGenericTypeDefinition()) { $rt = $rt.GenericTypeArguments[0] }
      (Get-ConnectionInformation).TenantID.GetType() | Should -Be $rt
    }
  }
}

Describe 'Fake vs the parameters setup-mail.ps1 uses (all commands)' {
  It 'the fake <Command> accepts -<Parameters>' -ForEach $script:UsageCases {
    $fake = Get-FakeCommand $Command
    foreach ($p in $Parameters | Where-Object { $_ -notin $script:Common }) {
      $fake.Parameters.ContainsKey($p) | Should -BeTrue -Because "setup-mail.ps1 passes -$p to $Command; the fake must model it"
    }
  }
}

# ------------------------------------------------------------------------------------------------
# Part 2: documented behaviour. Each It names the page it comes from; quotes are verbatim.
# AppRBAC = https://learn.microsoft.com/en-us/exchange/permissions-exo/application-rbac
# Ref     = https://learn.microsoft.com/en-us/powershell/module/exchangepowershell/<cmdlet>
# ------------------------------------------------------------------------------------------------
Describe 'Fake vs Microsoft documentation: Exchange Online' {
  BeforeAll { . (Join-Path $PSScriptRoot 'FakeM365.ps1') }
  BeforeEach {
    $null = New-FakeTenant -Mailboxes @('office@church.org', 'halley@church.org')
    $script:App = New-MgApplication -DisplayName 'Halley Mail' -SignInAudience 'AzureADMyOrg'
    $script:Sp = New-MgServicePrincipal -AppId $script:App.AppId
  }

  It 'New-ServicePrincipal takes the enterprise-app (service principal) object id, not the app registration''s (AppRBAC: "Don''t use the IDs from the App Registrations page")' {
    { New-ServicePrincipal -AppId $script:App.AppId -ObjectId $script:App.Id -DisplayName 'x' } | Should -Throw
    $esp = New-ServicePrincipal -AppId $script:App.AppId -ObjectId $script:Sp.Id -DisplayName 'Halley Mail'
    # AppRBAC example output columns: DisplayName ObjectId AppId
    foreach ($p in 'DisplayName', 'ObjectId', 'AppId') { $esp.PSObject.Properties.Name | Should -Contain $p }
  }

  It 'Get-ServicePrincipal -Identity accepts the AppId or ObjectId (Ref get-serviceprincipal)' {
    $null = New-ServicePrincipal -AppId $script:App.AppId -ObjectId $script:Sp.Id -DisplayName 'Halley Mail'
    (Get-ServicePrincipal -Identity $script:App.AppId).ObjectId | Should -Be $script:Sp.Id
    (Get-ServicePrincipal -Identity $script:Sp.Id).AppId | Should -Be $script:App.AppId
    Get-ServicePrincipal -Identity 'nope' -ErrorAction SilentlyContinue | Should -BeNullOrEmpty
  }

  It 'New-ManagementScope output: Name, ScopeRestrictionType=RecipientScope, Exclusive=False, filter in RecipientFilter (AppRBAC example)' {
    $s = New-ManagementScope -Name 'Canadian users' -RecipientRestrictionFilter "CustomAttribute1 -eq '012332'"
    $s.ScopeRestrictionType | Should -Be 'RecipientScope'
    $s.Exclusive | Should -BeFalse
    $s.RecipientFilter | Should -Be "CustomAttribute1 -eq '012332'"
  }

  It 'role assignment for an app: RoleAssigneeName is the service principal ObjectId, RoleAssigneeType ServicePrincipal, AssignmentMethod Direct, Name starts with the role (AppRBAC example)' {
    $null = New-ServicePrincipal -AppId $script:App.AppId -ObjectId $script:Sp.Id -DisplayName 'Halley Mail'
    $a = New-ManagementRoleAssignment -App $script:Sp.Id -Role 'Application Mail.Read'
    $a.RoleAssigneeName | Should -Be $script:Sp.Id
    $a.RoleAssigneeType | Should -Be 'ServicePrincipal'
    $a.AssignmentMethod | Should -Be 'Direct'
    $a.Name | Should -BeLike 'Application Mail.Read*'
  }

  It 'New-ManagementRoleAssignment -App accepts the ObjectID, AppID or DisplayName (AppRBAC syntax: -App takes ObjectID, AppID, or DisplayName)' {
    $null = New-ServicePrincipal -AppId $script:App.AppId -ObjectId $script:Sp.Id -DisplayName 'Halley Mail'
    foreach ($id in $script:Sp.Id, $script:App.AppId, 'Halley Mail') {
      (New-ManagementRoleAssignment -App $id -Role 'Application Mail.Read').RoleAssigneeName | Should -Be $script:Sp.Id
    }
  }

  It 'application roles can only be assigned to registered service principals (AppRBAC: "Application roles can only be assigned to Service Principals")' {
    { New-ManagementRoleAssignment -App $script:App.AppId -Role 'Application Mail.Read' } | Should -Throw
  }

  It 'setup-mail.ps1 only uses documented application role names (AppRBAC role list)' {
    $documented = 'Application Mail.Read', 'Application Mail.ReadBasic', 'Application Mail.ReadWrite', 'Application Mail.Send', 'Application MailboxSettings.Read', 'Application MailboxSettings.ReadWrite', 'Application Calendars.Read', 'Application Calendars.ReadWrite', 'Application Contacts.Read', 'Application Contacts.ReadWrite', 'Application Mail Full Access', 'Application Exchange Full Access', 'Application EWS.AccessAsApp', 'Application SMTP.SendAsApp'
    $text = Get-Content (Join-Path $PSScriptRoot '..' 'setup-mail.ps1') -Raw
    $used = [regex]::Matches($text, "'(Application [A-Za-z.\- ]+?)'") | ForEach-Object { $_.Groups[1].Value } | Sort-Object -Unique
    $used | Should -Not -BeNullOrEmpty
    foreach ($r in $used) { $documented | Should -Contain $r }
  }

  It 'Test-ServicePrincipalAuthorization output columns and values (Ref test-serviceprincipalauthorization, Example 1)' {
    # RoleName  GrantedPermissions  AllowedResourceScope  ScopeType  InScope
    # Application Mail.Read  Mail.Read  Canadian Employees  CustomRecipientScope  True
    # Application Contacts.Read  Contacts.Read  Organization  Organization  True
    $null = New-ServicePrincipal -AppId $script:App.AppId -ObjectId $script:Sp.Id -DisplayName 'Halley Mail'
    $mbx = $global:FakeTenant.Mailboxes['halley@church.org']
    $null = New-ManagementScope -Name 'Halley only' -RecipientRestrictionFilter "ExternalDirectoryObjectId -eq '$($mbx.ExternalDirectoryObjectId)'"
    $null = New-ManagementRoleAssignment -App $script:App.AppId -Role 'Application Mail.Read' -CustomResourceScope 'Halley only'
    $null = New-ManagementRoleAssignment -App $script:App.AppId -Role 'Application Contacts.Read'
    $rows = @(Test-ServicePrincipalAuthorization -Identity $script:App.AppId -Resource 'office@church.org')
    $rows.Count | Should -Be 2
    $rows[0].PSObject.Properties.Name | Should -Be @('RoleName', 'GrantedPermissions', 'AllowedResourceScope', 'ScopeType', 'InScope')
    $scoped = $rows | Where-Object RoleName -eq 'Application Mail.Read'
    $scoped.GrantedPermissions | Should -Be 'Mail.Read'
    $scoped.AllowedResourceScope | Should -Be 'Halley only'
    $scoped.ScopeType | Should -Be 'CustomRecipientScope'
    $scoped.InScope | Should -BeFalse -Because 'the canary mailbox is outside the scope'
    $org = $rows | Where-Object RoleName -eq 'Application Contacts.Read'
    $org.AllowedResourceScope | Should -Be 'Organization'
    $org.ScopeType | Should -Be 'Organization'
    $org.InScope | Should -BeTrue
    (Test-ServicePrincipalAuthorization -Identity $script:App.AppId -Resource 'halley@church.org' | Where-Object RoleName -eq 'Application Mail.Read').InScope | Should -BeTrue
  }

  It 'Test-ServicePrincipalAuthorization excludes Entra grants (Ref: "This method excludes permissions that might be granted separately in Microsoft Entra ID")' {
    $null = New-ServicePrincipal -AppId $script:App.AppId -ObjectId $script:Sp.Id -DisplayName 'Halley Mail'
    $global:FakeTenant.AppRoleAssignments.Add([pscustomobject]@{ PrincipalId = $script:Sp.Id; ResourceId = 'sp-graph'; AppRoleId = 'e2a3a72e-5f79-4c64-b1b1-878b674786c9' })
    Test-ServicePrincipalAuthorization -Identity $script:App.AppId -Resource 'office@church.org' | Should -BeNullOrEmpty
  }

  It 'Test-ServicePrincipalAuthorization bypasses the permission cache (AppRBAC Limitations: "the test command bypasses this cache")' {
    $global:FakeTenant.PropagationPending = $true
    $null = New-ServicePrincipal -AppId $script:App.AppId -ObjectId $script:Sp.Id -DisplayName 'Halley Mail'
    $null = New-ManagementScope -Name 'Halley only' -RecipientRestrictionFilter "ExternalDirectoryObjectId -eq '$($global:FakeTenant.Mailboxes['halley@church.org'].ExternalDirectoryObjectId)'"
    $null = New-ManagementRoleAssignment -App $script:App.AppId -Role 'Application Mail.Read' -CustomResourceScope 'Halley only'
    (Test-ServicePrincipalAuthorization -Identity $script:App.AppId -Resource 'halley@church.org').InScope | Should -BeTrue
  }

  It 'the scope filter setup-mail.ps1 writes uses a documented filterable property and syntax (recipientfilter-properties: ExternalDirectoryObjectId; syntax "Property -ComparisonOperator ''Value''")' {
    $text = Get-Content (Join-Path $PSScriptRoot '..' 'setup-mail.ps1') -Raw
    $text | Should -Match ([regex]::Escape('$filter = "ExternalDirectoryObjectId -eq ''$mailboxObjectId''"'))
  }

  It 'Get-Mailbox returns the properties the script reads (Ref get-mailbox; ExternalDirectoryObjectId is a mailbox property)' {
    $m = Get-Mailbox -Identity 'office@church.org'
    foreach ($p in 'ExternalDirectoryObjectId', 'RecipientTypeDetails', 'PrimarySmtpAddress', 'DisplayName') { $m.PSObject.Properties.Name | Should -Contain $p }
  }

  It 'Get-Mailbox for a missing mailbox: a non-terminating ManagementObjectNotFoundException' {
    Get-Mailbox -Identity 'nobody@church.org' -ErrorAction SilentlyContinue | Should -BeNullOrEmpty
    $e = $null
    try { Get-Mailbox -Identity 'nobody@church.org' -ErrorAction Stop } catch { $e = $_ }
    $e.FullyQualifiedErrorId | Should -Match 'ManagementObjectNotFoundException'
    $e.Exception.Message | Should -Match "The operation couldn't be performed because object 'nobody@church.org' couldn't be found"
  }

  It 'setup-mail.ps1 does not use the EXO REST cmdlets that load Microsoft.OData.Core (assembly clash seen in Azure Cloud Shell)' {
    Get-Content (Join-Path $PSScriptRoot '..' 'setup-mail.ps1') -Raw | Should -Not -Match '\bGet-EXO\w+'
  }

  It 'New-Mailbox -Shared creates a SharedMailbox (Ref new-mailbox: the Shared switch "is required to create shared mailboxes")' {
    (New-Mailbox -Shared -Name 'Sales Department' -DisplayName 'Sales Department' -PrimarySmtpAddress 'sales@church.org').RecipientTypeDetails | Should -Be 'SharedMailbox'
  }

  It 'Get-MailboxPermission fields and the default SELF entry (Ref get-mailboxpermission: "FullAccess and ReadPermission are directly assigned to NT AUTHORITY\SELF")' {
    $rows = @(Get-MailboxPermission -Identity 'halley@church.org')
    foreach ($p in 'Identity', 'User', 'AccessRights', 'IsInherited', 'Deny') { $rows[0].PSObject.Properties.Name | Should -Contain $p }
    $self = $rows | Where-Object User -eq 'NT AUTHORITY\SELF'
    $self.AccessRights | Should -Contain 'FullAccess'
    $self.AccessRights | Should -Contain 'ReadPermission'
    $self.IsInherited | Should -BeFalse
  }

  It 'RejectDirectSend is a Boolean, off by default for existing tenants (Ref set-organizationconfig; Exchange Team blog)' {
    (Get-OrganizationConfig).RejectDirectSend | Should -BeOfType [bool]
    (Get-OrganizationConfig).RejectDirectSend | Should -BeFalse
    Set-OrganizationConfig -RejectDirectSend $true
    (Get-OrganizationConfig).RejectDirectSend | Should -BeTrue
  }

  It 'Get-ConnectionInformation returns the documented properties (Ref get-connectioninformation)' {
    Connect-ExchangeOnline -ShowBanner:$false
    $c = Get-ConnectionInformation
    foreach ($p in 'ConnectionId', 'State', 'Id', 'Name', 'UserPrincipalName', 'ConnectionUri', 'TenantID', 'TokenStatus') { $c.PSObject.Properties.Name | Should -Contain $p }
    $c.State | Should -Be 'Connected'
    $c.Name | Should -Be 'ExchangeOnline_1'
    $c.ConnectionUri | Should -Be 'https://outlook.office365.com'
    $c.TokenStatus | Should -Be 'Active'
    $c.PSObject.Properties.Name | Should -Not -Contain 'ModuleVersion' -Because 'ModuleVersion is not a documented property; the script must not read it'
  }

  It 'setup-mail.ps1 reads only documented Get-ConnectionInformation properties' {
    $text = Get-Content (Join-Path $PSScriptRoot '..' 'setup-mail.ps1') -Raw
    $read = [regex]::Matches($text, '\$conn\.(\w+)') | ForEach-Object { $_.Groups[1].Value } | Sort-Object -Unique
    $documented = 'ConnectionId', 'State', 'Id', 'Name', 'UserPrincipalName', 'ConnectionUri', 'AzureAdAuthorizationEndpointUri', 'TokenExpiryTimeUTC', 'CertificateAuthentication', 'ModuleName', 'ModulePrefix', 'Organization', 'DelegatedOrganization', 'AppId', 'PageSize', 'TenantID', 'TokenStatus', 'ConnectionUsedForInbuiltCmdlets', 'IsEopSession'
    foreach ($p in $read) { $documented | Should -Contain $p }
  }
}

# GraphApp  = https://learn.microsoft.com/en-us/graph/applications-how-to-add-certificate
# KeyCred   = https://learn.microsoft.com/en-us/graph/api/resources/keycredential?view=graph-rest-1.0
# AppGet    = https://learn.microsoft.com/en-us/graph/api/application-get?view=graph-rest-1.0
# PermRef   = https://learn.microsoft.com/en-us/graph/permissions-reference
# MgCmdlets = https://learn.microsoft.com/en-us/powershell/module/microsoft.graph.applications/<cmdlet>?view=graph-powershell-1.0
Describe 'Fake vs Microsoft documentation: Microsoft Graph' {
  BeforeAll {
    . (Join-Path $PSScriptRoot 'FakeM365.ps1')
    $script:C1 = New-TestCertificate (Join-Path $TestDrive 'g1.cer')
    $script:C2 = New-TestCertificate (Join-Path $TestDrive 'g2.cer')
    # customKeyIdentifier comes back as the thumbprint's hex text, base64-decoded (observed on a real tenant)
    function Hex([byte[]]$b) { [Convert]::ToBase64String($b) }
    function NewKey([byte[]]$bytes) { @{ Type = 'AsymmetricX509Cert'; Usage = 'Verify'; Key = $bytes; DisplayName = 'CN=Halley Mail' } }
  }
  BeforeEach {
    $null = New-FakeTenant
    $script:App = New-MgApplication -DisplayName 'Halley Mail' -SignInAudience 'AzureADMyOrg'
  }

  It 'customKeyIdentifier defaults to the certificate thumbprint (KeyCred docs), returned as its hex text base64-decoded (real tenant run, Microsoft.Graph 2.41.2)' {
    Update-MgApplication -ApplicationId $script:App.Id -KeyCredentials @(NewKey $script:C1.Bytes)
    Hex $script:App.KeyCredentials[0].CustomKeyIdentifier | Should -Be $script:C1.Thumbprint
  }

  It 'PATCH keyCredentials replaces the collection (GraphApp: "including only the new certificate replaces the existing certificates")' {
    Update-MgApplication -ApplicationId $script:App.Id -KeyCredentials @(NewKey $script:C1.Bytes)
    Update-MgApplication -ApplicationId $script:App.Id -KeyCredentials @(NewKey $script:C2.Bytes)
    @($script:App.KeyCredentials).Count | Should -Be 1
    Hex $script:App.KeyCredentials[0].CustomKeyIdentifier | Should -Be $script:C2.Thumbprint
  }

  It 'keeping a certificate means sending it again with its key (GraphApp example re-sends "key" and "customKeyIdentifier")' {
    Update-MgApplication -ApplicationId $script:App.Id -KeyCredentials @(NewKey $script:C1.Bytes)
    $old = (Get-MgApplication -ApplicationId $script:App.Id -Property 'keyCredentials').KeyCredentials[0]
    $keep = @{ Type = $old.Type; Usage = $old.Usage; Key = $old.Key; CustomKeyIdentifier = $old.CustomKeyIdentifier; DisplayName = $old.DisplayName }
    Update-MgApplication -ApplicationId $script:App.Id -KeyCredentials @($keep, (NewKey $script:C2.Bytes))
    @($script:App.KeyCredentials | ForEach-Object { Hex $_.CustomKeyIdentifier }) | Should -Be @($script:C1.Thumbprint, $script:C2.Thumbprint)
  }

  It 'an existing certificate sent back without key bytes is not relied on: the fake rejects it (undocumented on Learn; azurerator reports KeyCredentialsInvalidValue, Microsoft Q&A reports the opposite for service principals)' {
    Update-MgApplication -ApplicationId $script:App.Id -KeyCredentials @(NewKey $script:C1.Bytes)
    $old = $script:App.KeyCredentials[0]
    $e = $null
    try { Update-MgApplication -ApplicationId $script:App.Id -KeyCredentials @(@{ KeyId = $old.KeyId; Type = $old.Type; Usage = $old.Usage; Key = $null }, (NewKey $script:C2.Bytes)) -ErrorAction Stop } catch { $e = $_ }
    $e.Exception.Message | Should -Match 'ErrorCode: KeyCredentialsInvalidValue'
    @($script:App.KeyCredentials).Count | Should -Be 1 -Because 'a rejected PATCH changes nothing'
  }

  It 'type and usage must be AsymmetricX509Cert and Verify (GraphApp)' {
    { Update-MgApplication -ApplicationId $script:App.Id -KeyCredentials @(@{ Type = 'Symmetric'; Usage = 'Sign'; Key = $script:C1.Bytes }) -ErrorAction Stop } | Should -Throw
  }

  It 'key bytes are only returned with $select=keyCredentials on a single application (KeyCred: "Requires $select to retrieve ... otherwise, it''s always null")' {
    Update-MgApplication -ApplicationId $script:App.Id -KeyCredentials @(NewKey $script:C1.Bytes)
    (Get-MgApplication -ApplicationId $script:App.Id).KeyCredentials[0].Key | Should -BeNullOrEmpty
    (Get-MgApplication -Filter "displayName eq 'Halley Mail'" -All).KeyCredentials[0].Key | Should -BeNullOrEmpty
    $sel = (Get-MgApplication -ApplicationId $script:App.Id -Property 'keyCredentials').KeyCredentials[0].Key
    [System.Linq.Enumerable]::SequenceEqual([byte[]]$sel, [byte[]]$script:C1.Bytes) | Should -BeTrue
  }

  It 'setup-mail.ps1 reads existing keys with -Property keyCredentials before adding a certificate' {
    $text = Get-Content (Join-Path $PSScriptRoot '..' 'setup-mail.ps1') -Raw
    $text | Should -Match ([regex]::Escape("Get-MgApplication -ApplicationId `$app.Id -Property 'keyCredentials'"))
    $text | Should -Not -Match 'KeyId = \$_\.KeyId' -Because 'existing entries are re-sent with their key, not by keyId'
  }

  It 'Get-MgApplication -ApplicationId takes the object id; an appId is a 404 Request_ResourceNotFound, non-terminating, in the SDK''s error layout (AppGet; msgraph-sdk-powershell #2848)' {
    (Get-MgApplication -ApplicationId $script:App.Id).AppId | Should -Be $script:App.AppId
    Get-MgApplication -ApplicationId $script:App.AppId -ErrorAction SilentlyContinue | Should -BeNullOrEmpty
    $e = $null
    try { Get-MgApplication -ApplicationId $script:App.AppId -ErrorAction Stop } catch { $e = $_ }
    $e.Exception.Message | Should -Match "Resource '.+' does not exist or one of its queried reference-property objects are not present\."
    $e.Exception.Message | Should -Match 'Status: 404 \(NotFound\)'
    $e.Exception.Message | Should -Match 'ErrorCode: Request_ResourceNotFound'
    $e.Exception.Message | Should -Match 'request-id\s+: [0-9a-f-]{36}'
    $e.FullyQualifiedErrorId | Should -Match 'GetMgApplication_Get'
  }

  It 'Microsoft Graph''s service principal: appId 00000003-0000-0000-c000-000000000000 with the documented application permission ids (PermRef)' {
    $g = Get-MgServicePrincipal -Filter "appId eq '00000003-0000-0000-c000-000000000000'"
    $g.DisplayName | Should -Be 'Microsoft Graph'
    ($g.AppRoles | Where-Object Value -eq 'Mail.Read').Id | Should -Be '810c84a8-4a9e-49e6-bf7d-12d183f40d01'
    ($g.AppRoles | Where-Object Value -eq 'Mail.ReadWrite').Id | Should -Be 'e2a3a72e-5f79-4c64-b1b1-878b674786c9'
    ($g.AppRoles | Where-Object Value -eq 'Mail.Send').Id | Should -Be 'b633e1c5-b582-4048-a93e-9f11b44c7e96'
  }

  It 'app role assignments expose AppRoleId, PrincipalId and ResourceId (MgCmdlets get-mgserviceprincipalapproleassignment example)' {
    $sp = New-MgServicePrincipal -AppId $script:App.AppId
    $global:FakeTenant.AppRoleAssignments.Add([pscustomobject]@{ Id = 'x'; PrincipalId = $sp.Id; PrincipalType = 'ServicePrincipal'; ResourceId = 'sp-graph'; ResourceDisplayName = 'Microsoft Graph'; AppRoleId = 'b633e1c5-b582-4048-a93e-9f11b44c7e96' })
    $a = Get-MgServicePrincipalAppRoleAssignment -ServicePrincipalId $sp.Id
    foreach ($p in 'AppRoleId', 'PrincipalId', 'ResourceId') { $a.PSObject.Properties.Name | Should -Contain $p }
  }

  It 'New-MgServicePrincipal -AppId needs an existing application (MgCmdlets new-mgserviceprincipal: "its appId property")' {
    { New-MgServicePrincipal -AppId '00000000-0000-0000-0000-000000000000' -ErrorAction Stop } | Should -Throw
    (New-MgServicePrincipal -AppId $script:App.AppId).AppId | Should -Be $script:App.AppId
  }

  It 'Get-MgContext after a delegated sign-in: Account, TenantId, Scopes, AuthType Delegated (MgCmdlets get-mgcontext example)' {
    Connect-MgGraph -Scopes 'Application.ReadWrite.All', 'Directory.Read.All' -NoWelcome
    $c = Get-MgContext
    $c.Account | Should -Be 'admin@church.org'
    $c.AuthType | Should -Be 'Delegated'
    $c.Scopes | Should -Contain 'Application.ReadWrite.All'
    $c.TenantId | Should -Not -BeNullOrEmpty
  }

  It 'setup-mail.ps1 creates the app with the documented single-tenant audience (MgCmdlets new-mgapplication: AzureADMyOrg)' {
    Get-Content (Join-Path $PSScriptRoot '..' 'setup-mail.ps1') -Raw | Should -Match "-SignInAudience 'AzureADMyOrg'"
  }
}

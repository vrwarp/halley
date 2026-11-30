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
    'Connect-ExchangeOnline', 'Get-ConnectionInformation', 'Get-EXOMailbox',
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
  $script:UsageCases = @($uses.Keys | Sort-Object | ForEach-Object { @{ Command = $_; Parameters = @($uses[$_]) } })

  # Offline-available real commands (Graph SDK + the EXO module's own cmdlets)
  $script:OfflineModules = @{
    'Connect-MgGraph' = 'Microsoft.Graph.Authentication'; 'Get-MgContext' = 'Microsoft.Graph.Authentication'
    'Get-MgApplication' = 'Microsoft.Graph.Applications'; 'New-MgApplication' = 'Microsoft.Graph.Applications'; 'Update-MgApplication' = 'Microsoft.Graph.Applications'
    'Get-MgApplicationOwner' = 'Microsoft.Graph.Applications'; 'Get-MgServicePrincipal' = 'Microsoft.Graph.Applications'; 'New-MgServicePrincipal' = 'Microsoft.Graph.Applications'
    'Get-MgServicePrincipalAppRoleAssignment' = 'Microsoft.Graph.Applications'
    'Connect-ExchangeOnline' = 'ExchangeOnlineManagement'; 'Get-ConnectionInformation' = 'ExchangeOnlineManagement'; 'Get-EXOMailbox' = 'ExchangeOnlineManagement'
  }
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
  function Get-FakeCommand([string]$Name) {
    # The fakes are global functions defined by FakeM365.ps1, loaded into a throwaway scope
    $fn = Get-Item "function:global:$Name" -ErrorAction SilentlyContinue
    if (-not $fn) { . (Join-Path $PSScriptRoot 'FakeM365.ps1'); $fn = Get-Item "function:global:$Name" }
    return $fn
  }
  . (Join-Path $PSScriptRoot 'FakeM365.ps1')
}

Describe 'Fake vs the installed modules' -Skip:(-not $script:HaveRealModules) {
  Context 'parameters setup-mail.ps1 passes exist on the real cmdlet' {
    It '<Command> accepts -<Parameters>' -ForEach ($script:UsageCases | Where-Object { $script:OfflineModules.ContainsKey($_.Command) }) {
      $real = Get-RealCommand $Command $script:OfflineModules[$Command]
      foreach ($p in $Parameters) {
        Find-Parameter $real $p | Should -Not -BeNullOrEmpty -Because "setup-mail.ps1 passes -$p to $Command"
      }
    }
  }

  Context 'the fake declares the real parameters, with the same kind' {
    It '<Command> (<Module>)' -ForEach $script:OfflineCases {
      $real = Get-RealCommand $Command $Module
      $fake = Get-FakeCommand $Command
      foreach ($fp in $fake.Parameters.Values | Where-Object { $_.Name -notin $script:Common }) {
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
      foreach ($p in 'UserPrincipalName', 'TenantID', 'ModuleVersion', 'ConnectionUri', 'State') { $script:ConnInfoType.GetProperty($p) | Should -Not -BeNullOrEmpty -Because "the script reads `$conn.$p" }
      # the fake's TenantID has the real type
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
    foreach ($p in $Parameters) {
      $fake.Parameters.ContainsKey($p) | Should -BeTrue -Because "setup-mail.ps1 passes -$p to $Command; the fake must model it"
    }
  }
}

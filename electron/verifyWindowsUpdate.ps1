$ErrorActionPreference = 'Stop'
$app = Get-AuthenticodeSignature -LiteralPath $env:DF_APP
if ($app.Status -ne 'Valid' -or !$app.SignerCertificate) { throw 'Invalid application signature' }
foreach ($file in @($env:DF_INSTALLER, $env:DF_UNINSTALLER)) {
    if (!$file) { continue }
    $signature = Get-AuthenticodeSignature -LiteralPath $file
    if ($signature.Status -ne 'Valid' -or !$signature.SignerCertificate -or
        $signature.SignerCertificate.Thumbprint -ne $app.SignerCertificate.Thumbprint) {
        throw 'Invalid signature or different signing certificate'
    }
}
$info = (Get-Item -LiteralPath $env:DF_INSTALLER).VersionInfo
if ($info.ProductName -ne 'DesktopFairy' -or
    $info.ProductVersion -notin @($env:DF_VERSION, "$env:DF_VERSION.0")) {
    throw 'Wrong product or version'
}
[Console]::Write('VALID')

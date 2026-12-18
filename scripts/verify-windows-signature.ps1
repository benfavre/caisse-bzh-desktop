param(
  [Parameter(Mandatory)][string]$Path,
  [Parameter(Mandatory)][string]$Publisher
)
$ErrorActionPreference = 'Stop'
$signature = Get-AuthenticodeSignature -LiteralPath $Path
if ($signature.Status -ne 'Valid' -or $signature.SignatureType -ne 'Authenticode') {
  throw "Missing or untrusted Authenticode signature on $Path ($($signature.Status))"
}
if ($signature.SignerCertificate.Subject -ne $Publisher.Trim()) {
  throw "Unexpected publisher for $Path ($($signature.SignerCertificate.Subject))"
}
if (!$signature.TimeStamperCertificate) { throw "Missing trusted timestamp on $Path" }
Write-Host "Verified signed and timestamped $Path ($Publisher)"

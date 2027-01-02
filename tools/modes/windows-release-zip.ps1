function Test-WindowsReleaseZip {
  param([string]$Archive,[string]$Bundle,[string]$UpdateZip,[string[]]$RequiredFiles)
  if((Get-Item -LiteralPath $Archive).Length -ge 2GB){throw 'Windows ZIP must be smaller than 2 GiB.'}
  $names=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
  $utf8=[Text.UTF8Encoding]::new($false,$true)
  $zip=[IO.Compression.ZipFile]::Open($Archive,[IO.Compression.ZipArchiveMode]::Read,$utf8)
  try{
    foreach($entry in $zip.Entries){
      $name=$entry.FullName
      if($name -match '(^/|\\|:|(^|/)\.{1,2}(/|$)|//|/$)' -or !$names.Add($name)){
        throw "Unsafe or duplicate Windows ZIP entry: $name"
      }
      if($RequiredFiles -cnotcontains $name){throw "Unexpected Windows ZIP entry: $name"}
      $original=if($name -ceq 'Login.zip'){$UpdateZip}else{Join-Path $Bundle $name}
      $inputStream=$entry.Open()
      try{$entryHash=(Get-FileHash -InputStream $inputStream).Hash}
      finally{$inputStream.Dispose()}
      if($entryHash -cne (Get-FileHash -LiteralPath $original).Hash){
        throw "Windows ZIP entry SHA-256 mismatch: $name"
      }
    }
    foreach($name in $RequiredFiles){
      if(!$names.Contains($name)){throw "Missing Windows ZIP entry: $name"}
    }
  }finally{$zip.Dispose()}
}

function New-WindowsReleaseZip {
  param([string]$Archive,[string]$Bundle,[string]$UpdateName,[string]$ReceiptName,[string[]]$RequiredFiles)
  $allowed=$RequiredFiles+@($UpdateName,$ReceiptName)
  $files=@(Get-ChildItem -LiteralPath $Bundle -File -Recurse -Force)
  foreach($file in $files){
    $name=$file.FullName.Substring($Bundle.Length+1).Replace('\','/')
    if($allowed -cnotcontains $name){throw "Unexpected bundle file: $name"}
  }
  $utf8=[Text.UTF8Encoding]::new($false,$true)
  $zip=[IO.Compression.ZipFile]::Open($Archive,[IO.Compression.ZipArchiveMode]::Create,$utf8)
  try{
    foreach($name in $RequiredFiles){
      [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
        $zip,(Join-Path $Bundle $name),$name,[IO.Compression.CompressionLevel]::NoCompression)
    }
  }finally{$zip.Dispose()}
  Test-WindowsReleaseZip -Archive $Archive -Bundle $Bundle -UpdateZip (Join-Path $Bundle $UpdateName) -RequiredFiles $RequiredFiles
}

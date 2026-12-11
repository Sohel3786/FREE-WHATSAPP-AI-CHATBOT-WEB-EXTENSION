# build-zip.ps1
# Automates packaging the clean Chrome Extension into a POSIX-compliant ZIP archive

$ErrorActionPreference = "Stop"
$scriptDir = $PSScriptRoot
if (-not $scriptDir) { $scriptDir = (Get-Location).Path }

$zipName = "unreal-talker-pro-v2.5.0.zip"
$distDir = Join-Path $scriptDir "dist"
if (-not (Test-Path $distDir)) {
    New-Item -ItemType Directory -Path $distDir -Force | Out-Null
}
$zipPath = Join-Path $distDir $zipName

Write-Host "Executing automated test suite before packaging..." -ForegroundColor Cyan
& node "$scriptDir\tests\run_tests.js"
if ($LASTEXITCODE -ne 0) {
    Write-Error "Automated test suite failed! Packaging aborted to prevent shipping broken build."
    exit 1
}
Write-Host "All tests passed! Proceeding to package extension..." -ForegroundColor Green

if (Test-Path $zipPath) { Remove-Item $zipPath -Force }

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

$filesToInclude = @(
    "manifest.json",
    "background.js",
    "content.js",
    "popup.html",
    "popup.css",
    "popup.js",
    "dashboard.html",
    "dashboard.css",
    "dashboard.js",
    "index.js",
    "lmstudio.js",
    "ollama.js",
    "openai.js",
    "claude.js",
    "gemini.js",
    "deepseek.js",
    "openrouter.js",
    "nvidia.js",
    "local-compatible.js",
    "fetchWithBackoff.js",
    "prompts.js",
    "storage.js",
    "phoneUtils.js",
    "logger.js",
    "csv.js",
    "followup.js",
    "defaultPresets.js",
    "package.json",
    "README.md",
    "build-zip.ps1",
    "repositories/productsRepository.js",
    "repositories/templatesRepository.js",
    "repositories/interactionLogger.js",
    "repositories/leadsRepository.js",
    "repositories/backupRepository.js",
    "formatters/chatFormatter.js",
    "formatters/leadsExporter.js",
    "formatters/sentimentAnalyzer.js",
    "tests/run_tests.js",
    "tests/enterprise_features.test.js",
    "tests/import_crawler.test.js",
    "tests/lmstudio_regression.test.js",
    "tests/nvidia_provider.test.js",
    "tests/open_weights_models.test.js",
    "tests/csv_security.test.js",
    "tests/prompts.test.js",
    "tests/background_integration.test.js",
    "tests/chat_sender_discrimination.test.js",
    "01_System_Prompt_and_Industry.txt",
    "02_Business_Knowledge_Base.txt",
    "03_Dynamic_Product_Catalog_RAG.txt",
    "04_Keyword_Routing.txt",
    "icon16.png",
    "icon32.png",
    "icon48.png",
    "icon128.png",
    "icons/icon16.png",
    "icons/icon32.png",
    "icons/icon48.png",
    "icons/icon128.png"
)

$zipStream = [System.IO.File]::Open($zipPath, [System.IO.FileMode]::Create)
$archive = New-Object System.IO.Compression.ZipArchive($zipStream, [System.IO.Compression.ZipArchiveMode]::Create)

foreach ($relPath in $filesToInclude) {
    # Strictly ensure POSIX forward slashes in ZIP entry names
    $entryName = $relPath.Replace('\', '/')
    $fullPath = Join-Path $scriptDir ($relPath.Replace('/', '\'))
    if (Test-Path $fullPath) {
        $entry = $archive.CreateEntry($entryName, [System.IO.Compression.CompressionLevel]::Optimal)
        $entryStream = $entry.Open()
        $fileStream = [System.IO.File]::OpenRead($fullPath)
        $fileStream.CopyTo($entryStream)
        $fileStream.Close()
        $entryStream.Close()
    }
}

$archive.Dispose()
$zipStream.Close()

$item = Get-Item $zipPath
Write-Host "Extension packaged successfully with POSIX forward slashes!" -ForegroundColor Green
Write-Host "File: $($item.FullName)" -ForegroundColor Yellow
Write-Host "Size: $([Math]::Round($item.Length / 1KB, 2)) KB" -ForegroundColor Yellow

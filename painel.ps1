# Painel da bancada motor-gerador (Windows): serve a pasta web/ e abre o navegador.
# Uso:  .\painel.ps1            abre o painel
#       .\painel.ps1 -Upload    grava o firmware no Uno e abre o painel
# A porta serial precisa estar livre: feche o monitor do PlatformIO e o do VS Code.
param([switch]$Upload, [int]$Porta = 8000)
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot

if ($Upload) {
  $pio = @(
    (Get-Command pio -ErrorAction SilentlyContinue).Source,
    (Get-Command platformio -ErrorAction SilentlyContinue).Source,
    "$env:USERPROFILE\.platformio\penv\Scripts\platformio.exe"
  ) | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
  if (-not $pio) { Write-Host "PlatformIO nao encontrado. Instale a extensao PlatformIO no VS Code." -ForegroundColor Red; exit 1 }
  Write-Host "== gravando o firmware com $pio ==" -ForegroundColor Cyan
  & $pio run -e uno -t upload
  if ($LASTEXITCODE -ne 0) { Write-Host "Falha na gravacao." -ForegroundColor Red; exit 1 }
}

# Python: prefere o lancador 'py', depois 'python' (ignora o atalho da Microsoft Store).
$python = $null
foreach ($c in 'py', 'python', 'python3') {
  $cmd = Get-Command $c -All -CommandType Application -ErrorAction SilentlyContinue |
    Where-Object { $_.Source -notmatch 'WindowsApps' } | Select-Object -First 1
  if ($cmd) { $python = $cmd.Source; break }
}
if (-not $python) {
  $python = Get-ChildItem "$env:LOCALAPPDATA\Programs\Python", "$env:LOCALAPPDATA\Python" -Filter python.exe -Recurse -ErrorAction SilentlyContinue |
    Select-Object -First 1 -ExpandProperty FullName
}
if (-not $python) { Write-Host "Python 3 nao encontrado. Instale em https://www.python.org/downloads/" -ForegroundColor Red; exit 1 }

$url = "http://127.0.0.1:$Porta/"
Write-Host "== painel em $url ==" -ForegroundColor Green
Write-Host "Use Chrome ou Edge (Web Serial). Feche esta janela ou Ctrl+C para encerrar o servidor."
Start-Job -ScriptBlock { param($u) Start-Sleep -Seconds 1; Start-Process $u } -ArgumentList $url | Out-Null
# Servidor HTTP local sem cache (evita que o navegador misture HTML novo com JS antigo).
$servidorPy = @'
import functools, http.server, sys

class SemCacheHandler(http.server.SimpleHTTPRequestHandler):
    def send_head(self):
        if self.headers:
            del self.headers['If-Modified-Since']
            del self.headers['If-None-Match']
        return super().send_head()

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()

http.server.test(
    HandlerClass=functools.partial(SemCacheHandler, directory='web'),
    ServerClass=http.server.ThreadingHTTPServer,
    port=int(sys.argv[1]),
    bind='127.0.0.1',
)
'@
& $python -c $servidorPy $Porta

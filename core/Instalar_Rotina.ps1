# ==============================================================================
# INSTALADOR DE TAREFA AGENDADA MENSAL (DESATIVADO)
# ==============================================================================
# Este script criava uma tarefa agendada como SYSTEM apontando para um script
# gravável pelo usuário (CriarTarefa.bat / ExecutarCheckup.bat), o que permitia
# escalonamento de privilégio. A criação foi desativada: o agendamento agora é
# feito pelo próprio CheckUP Windows, dentro do aplicativo.
# ==============================================================================

$OutputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Write-Host "=======================================================" -ForegroundColor Yellow
Write-Host " Instalar_Rotina.ps1 foi desativado.                   " -ForegroundColor Yellow
Write-Host " O agendamento do check-up automático agora é feito    " -ForegroundColor Yellow
Write-Host " pelo próprio aplicativo CheckUP Windows.              " -ForegroundColor Yellow
Write-Host " Nenhuma tarefa agendada foi criada por este script.   " -ForegroundColor Yellow
Write-Host "=======================================================" -ForegroundColor Yellow
exit 0

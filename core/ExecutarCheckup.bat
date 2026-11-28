@echo off
chcp 65001 > nul
rem Desativado na Onda 1 de seguranca: o .bat elevava o checkup.ps1 a partir de
rem pasta gravavel pelo usuario e o diagnostico gravava no perfil como Administrador.
rem O diagnostico agora e feito pelo proprio CheckUP (botao Executar Diagnostico), com saida
rem em pasta protegida copiada para o perfil pelo processo nao elevado.
echo O diagnostico agora e feito pelo proprio CheckUP (botao Executar Diagnostico).
echo Este launcher foi desativado por seguranca.
exit /b 0

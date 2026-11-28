@echo off
chcp 65001 > nul
rem Desativado na Onda 1 de seguranca: a tarefa antiga rodava como SYSTEM um
rem script em pasta gravavel pelo usuario (escalada de privilegio).
rem O agendamento agora e feito pelo app (aba Agendamento), com o script em
rem %ProgramData%\CheckUP protegido por ACL (Administrators + SYSTEM).
echo O agendamento agora e feito pelo proprio CheckUP (aba Agendamento).
echo Este instalador foi desativado por seguranca.
exit /b 0

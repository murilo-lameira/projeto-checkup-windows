@echo off
chcp 65001 > nul
rem Desativado na Onda 1 de seguranca: o .bat rodava limpeza/reparo elevado
rem a partir de pasta gravavel pelo usuario (risco de escalada de privilegio).
rem A limpeza e o reparo agora sao feitos pelo proprio CheckUP (aba Otimizacao/Manutencao),
rem com status em pasta protegida criada pelo processo elevado.
echo A limpeza e o reparo agora sao feitos pelo proprio CheckUP (aba Otimizacao).
echo Esta ferramenta foi desativada por seguranca.
exit /b 0

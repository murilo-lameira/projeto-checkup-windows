# Shim mínimo de brotli para o fontTools, usando o zlib nativo do Node (sem baixar pacote).
import subprocess
MODE_GENERIC, MODE_TEXT, MODE_FONT = 0, 1, 2
error = Exception
_JS_D = "const z=require('zlib');const c=[];process.stdin.on('data',d=>c.push(d));process.stdin.on('end',()=>process.stdout.write(z.brotliDecompressSync(Buffer.concat(c))))"
_JS_C = "const z=require('zlib');const c=[];const q=+process.argv[1],m=+process.argv[2],w=+process.argv[3];process.stdin.on('data',d=>c.push(d));process.stdin.on('end',()=>process.stdout.write(z.brotliCompressSync(Buffer.concat(c),{params:{[z.constants.BROTLI_PARAM_QUALITY]:q,[z.constants.BROTLI_PARAM_MODE]:m,[z.constants.BROTLI_PARAM_LGWIN]:w}})))"
def decompress(data):
    return subprocess.run(["node", "-e", _JS_D], input=data, capture_output=True, check=True).stdout
def compress(data, mode=0, quality=11, lgwin=22, lgblock=0):
    return subprocess.run(["node", "-e", _JS_C, str(quality), str(mode), str(lgwin)], input=data, capture_output=True, check=True).stdout

import sys,subprocess,re
data=subprocess.run(["gh","run","view",sys.argv[1],"-R","jekstrom/ai_jam","--log-failed"],capture_output=True,text=True).stdout
data=re.sub(r'(?:\x1b|\^\[|\x1B)\[[0-9;]*m','',data)
data=re.sub(chr(27)+r'\[[0-9;]*m','',data)
data=re.sub(re.escape('^[')+r'\[[0-9;]*m','',data)
open('/tmp/diceprof/ci2.log','w').write(data)
for l in data.splitlines():
 if re.search(r'FAIL |Caused by|×',l):
  print(l[:350])

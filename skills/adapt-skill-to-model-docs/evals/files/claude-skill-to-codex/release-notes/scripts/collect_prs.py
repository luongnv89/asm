import subprocess,sys
print(subprocess.run(["git","log","--merges","--format=%h %s",f"{sys.argv[1]}..{sys.argv[2]}"],capture_output=True,text=True).stdout)

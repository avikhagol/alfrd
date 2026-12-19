import runpy,tempfile,json
from pathlib import Path
from alfrd import superuser
import alfrd.gui
create=alfrd.gui.create_app
alfrd.gui.create_app=lambda config:create({**config,'ACCESS_TOKEN_REQUIRED':False})
tests=runpy.run_path('tests/test_input_files_edges.py')
c,h,url,root=tests['make_client'](Path(tempfile.mkdtemp(prefix='alfrd-lockdown-')),'avica')
original=superuser.load
def locked():
    d=original();d['lockdown']['read_only']=True;return d
superuser.load=locked
f=c.get(url).get_json()
print(json.dumps({'get':f,'post_status':c.post(url,json={'file':f['file'],'exists':f['exists'],'base_hash':f['base_hash'],'format':'key_value','changes':[{'key':'x','value':'1'}]},headers=h).status_code},indent=2))

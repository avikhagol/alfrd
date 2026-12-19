import sys,tempfile,pathlib
from alfrd.gui import create_app
from alfrd.gui.services import RuntimeCatalogReader
from alfrd.project_creation import create_project
from alfrd.runtime import RuntimeService,RuntimeStore
base=pathlib.Path(tempfile.mkdtemp(prefix="alfrd-browser-")); print(base,flush=True)
s=RuntimeStore(base/"runtime.sqlite"); s.initialize(); service=RuntimeService(s)
for name,template in [("avica","avica"),("basic","basic")]:
 root=base/name; create_project(service,root,template=template, draft={"targets":["TEST"]})
 if template=="avica":
  (root/"avica.inp").write_text("target_dir = reductions\nx = 1\n")
  folder=root/"reductions/RDV41/wd/input_template"; folder.mkdir(parents=True)
  for f in ["array.inp","observation.inp"]: (folder/f).write_text("x = 1\n")
  meta=root/"reductions/RDV41/wd/avica.meta"; meta.mkdir(parents=True)
  (meta/"sources_X_TEST.avica").write_text('{"NAME": ["TEST"]}')
from alfrd import superuser
original=superuser.load
def policy():
 d=original()
 if (base/"locked").exists(): d["lockdown"]["read_only"]=True
 return d
superuser.load=policy
app=create_app({"ACCESS_TOKEN_REQUIRED":False,"SECRET_KEY":"test","RUNTIME_SERVICE":service,"CATALOG_READER":RuntimeCatalogReader(service),"SQLALCHEMY_DATABASE_URI":f"sqlite:///{base}/catalog.sqlite"})
app.run(port=int(sys.argv[1]))

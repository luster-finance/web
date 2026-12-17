import json,sys,math,statistics
rows=json.load(open(sys.argv[1]))
for r in rows:
 samples=[s for s in r["samples"] if s["sequence"]>=0]
 values=sorted(s["onset"] for s in samples if s["onset"] is not None)
 q=lambda p:round(values[math.ceil(p*len(values))-1],1) if values else None
 raw0=r["samples"][:1]
 count={k:sum(x["requests"][k] for x in samples) for k in ("document","rsc","privy")}
 cls=sum(x["cls"] for x in samples)
 print(r["label"],r["condition"]["name"],"n",len(samples),"p50",q(.5),"p95",q(.95),"max",q(1),"missing",len(samples)-len(values),"first",round(raw0[0]["onset"],1) if raw0 and raw0[0]["onset"] else None,count,"CLS",round(cls,5),"errors",sum(len(x["errors"]) for x in samples),"badRoute",sum(not x["reached"] for x in samples))

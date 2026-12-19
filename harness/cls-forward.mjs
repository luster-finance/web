import http from 'node:http';
for(const port of [15331,15332]){
 http.createServer((req,res)=>{
  if(!['GET','HEAD'].includes(req.method))return res.writeHead(405).end();
  const proxy=http.request({hostname:'host.docker.internal',port,path:req.url,method:req.method,headers:{...req.headers,host:'127.0.0.1:'+port}},response=>{res.writeHead(response.statusCode,response.headers);response.pipe(res)});
  proxy.on('error',err=>{if(!res.headersSent)res.writeHead(502);res.end(err.message)});req.pipe(proxy);
 }).listen(port,'127.0.0.1');
}

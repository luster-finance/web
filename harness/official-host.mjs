import http from 'node:http';
import https from 'node:https';
const origins={before:'183c7076-luster-web-pr-preview.yamadaasuma.workers.dev',after:'94cd0d59-luster-web-pr-preview.yamadaasuma.workers.dev'};
const port=15330;
http.createServer((req,res)=>{
 const host=origins[req.headers['x-lus128-side']];
 if(!host || !['GET','HEAD'].includes(req.method)||!req.url.startsWith('/')){res.writeHead(400).end();return}
 const headers={...req.headers,host};delete headers['x-lus128-side'];delete headers.connection;
 const upstream=https.request({hostname:host,port:443,path:req.url,method:req.method,headers},response=>{
  res.writeHead(response.statusCode,response.headers);response.pipe(res);
 });
 upstream.on('error',err=>{console.error(err.message);if(!res.headersSent)res.writeHead(502);res.end()});req.pipe(upstream);
}).listen(port,'127.0.0.1',()=>console.log('Ready on port '+port));

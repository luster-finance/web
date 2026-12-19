import http from 'node:http';
import https from 'node:https';
const origins={before:'testnet.luster.finance',after:'cb9965f8-luster-web-pr-preview.yamadaasuma.workers.dev'};
const port=15330;
http.createServer((req,res)=>{
 const host=origins[req.headers['x-lus128-side']];
 if(!host || !['GET','HEAD'].includes(req.method)||!req.url.startsWith('/')){res.writeHead(400).end();return}
 const headers={...req.headers,host};delete headers['x-lus128-side'];delete headers.connection;
 if(host===origins.before)headers['cloudflare-workers-version-overrides']='luster-testnet="8f66bde9-c9f6-403c-bd25-b0445f78fba4"';
 const upstream=https.request({hostname:host,port:443,path:req.url,method:req.method,headers},response=>{
  res.writeHead(response.statusCode,response.headers);response.pipe(res);
 });
 upstream.on('error',err=>{console.error(err.message);if(!res.headersSent)res.writeHead(502);res.end()});req.pipe(upstream);
}).listen(port,'127.0.0.1',()=>console.log('Ready on port '+port));

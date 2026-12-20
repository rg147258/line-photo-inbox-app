import net from 'node:net';

export const DESKTOP_STOP_PIPE='\\\\.\\pipe\\LINEPhotoInbox.DesktopStop.v1';

export function createDesktopStopChannel(onQuit,{pipeName=DESKTOP_STOP_PIPE}={}){
 if(typeof onQuit!=='function')throw new TypeError('onQuit must be a function');
 const server=net.createServer(socket=>{
  let command='';
  socket.setEncoding('utf8');
  socket.on('data',chunk=>{
   command+=chunk;
   if(Buffer.byteLength(command,'utf8')>16){socket.destroy();return;}
   if(!'QUIT\n'.startsWith(command))socket.destroy();
  });
  socket.on('end',()=>{if(command==='QUIT\n')onQuit();socket.end();});
  socket.on('error',()=>{});
 });
 server.on('error',()=>{});
 server.listen(pipeName);
 return server;
}

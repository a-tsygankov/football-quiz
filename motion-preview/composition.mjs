export const FPS=30, FRAMES=180;
const clamp=x=>Math.min(1,Math.max(0,x));
const ease=x=>{x=clamp(x);return x*x*(3-2*x)};
export function scene(kind,frame){
 if(!['intro','tactic','reveal'].includes(kind))throw new RangeError('Unknown composition');
 if(!Number.isInteger(frame)||frame<0||frame>=FRAMES)throw new RangeError('Invalid frame');
 const t=frame/FPS;
 return {kind,frame,t,entrance:ease(t/.65),exit:1-ease((t-5.3)/.7),progress:frame/(FRAMES-1),countdown:Math.max(1,Math.ceil(5-t)),path:ease((t-.8)/3),score:Math.round(800*ease((t-1)/1.3))};
}
export function draw(ctx,kind,frame){
 const s=scene(kind,frame),w=1280,h=720;
 ctx.fillStyle='#101d18';ctx.fillRect(0,0,w,h);
 ctx.strokeStyle='#304b3a';ctx.lineWidth=2;
 for(let x=-720;x<w;x+=84){ctx.beginPath();ctx.moveTo(x,0);ctx.lineTo(x+720,h);ctx.stroke()}
 ctx.fillStyle='#d6f78e';ctx.fillRect(70,60,88,8);ctx.font='700 24px system-ui';ctx.fillText('FOOTBALL QUIZ / MOTION LAB',70,110);
 ctx.save();ctx.globalAlpha=s.entrance*s.exit;ctx.translate(0,30*(1-s.entrance));
 if(kind==='tactic'){
 ctx.fillStyle='#193d2d';ctx.fillRect(90,150,1100,460);ctx.strokeStyle='#a6c5ac';ctx.lineWidth=3;ctx.strokeRect(110,170,1060,420);ctx.beginPath();ctx.moveTo(640,170);ctx.lineTo(640,590);ctx.stroke();ctx.beginPath();ctx.arc(640,380,72,0,Math.PI*2);ctx.stroke();
 const x=300+650*s.path,y=460-170*s.path;ctx.strokeStyle='#d6f78e';ctx.lineWidth=8;ctx.beginPath();ctx.moveTo(300,460);ctx.lineTo(x,y);ctx.stroke();for(const [px,py] of [[300,460],[x,y],[850,480]]){ctx.fillStyle='#d6f78e';ctx.beginPath();ctx.arc(px,py,18,0,Math.PI*2);ctx.fill()}
 }else{ctx.fillStyle='#eff8e9';ctx.font='800 82px system-ui';ctx.fillText(kind==='intro'?'KNOW THE GAME':'ANSWER LOCKED',70,320);ctx.fillStyle='#d6f78e';ctx.font='800 112px system-ui';ctx.fillText(kind==='intro'?String(s.countdown):'+'+s.score+' pts',70,470);ctx.font='28px system-ui';ctx.fillText(kind==='intro'?'Watch closely. Every detail counts.':'Demo score · not a live game result',70,540)}
 ctx.restore();ctx.fillStyle='#324d3e';ctx.fillRect(70,655,1140,8);ctx.fillStyle='#d6f78e';ctx.fillRect(70,655,1140*s.progress,8);
}

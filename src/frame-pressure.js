'use strict';
// Échantillonne la fréquence visuelle, pas la cadence de messages du simulateur.
// Hystérésis : ne pas injecter/retirer en boucle lors d'une variation brève.
class FramePressure {
  constructor(){this.reset();}
  reset(){this.last=null;this.fps=null;this.level=0;this.low=0;this.high=0;}
  observe(rate, simSpeed, t=Date.now()){
    if(!Number.isFinite(rate)||rate<2||rate>300||!Number.isFinite(t)||Math.abs(simSpeed-1)>.05||!Number.isFinite(simSpeed))return;
    if(this.last!=null&&(t-this.last>6500||t<this.last))this.reset();
    if(this.last!=null&&t-this.last<1000)return;
    const dt=this.last==null?1000:Math.min(1500,t-this.last);
    this.last=t;this.fps=this.fps==null?rate:this.fps*.8+rate*.2;
    if(this.fps<25){this.low+=dt;this.high=0;}
    else if(this.fps>33){this.high+=dt;this.low=0;}
    else{this.low=0;this.high=0;}
    if(this.low>=9000){this.level=Math.min(2,this.level+1);this.low=0;}
    if(this.high>=22000){this.level=Math.max(0,this.level-1);this.high=0;}
  }
  state(now=Date.now()){
    if(this.last==null||now-this.last>6500||now<this.last)return {fps:null,level:0};
    return {fps:Math.round(this.fps),level:this.level};
  }
}
module.exports={FramePressure};

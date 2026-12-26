// Lighting is analytic: each place has a small sky function that both lights surfaces and shows up
// in reflections, so there are no textures to download.
const COMMON = `#version 300 es
precision highp float; precision highp int; precision highp sampler2DShadow;
`

export const MESH_VS = COMMON + `
layout(location=0) in vec3 aP; layout(location=1) in vec3 aN; layout(location=2) in vec2 aM;
uniform mat4 uVP, uM; uniform float uTime, uMirror; uniform int uScene; uniform vec3 uLands[8];
out vec3 vP, vN; flat out int vMat; out float vAux; flat out vec3 vLand; flat out int vTile;
void main(){
  vec3 p=aP, n=aN; vMat=int(aM.x+.5); vAux=aM.y; vLand=vec3(0); vTile=0;
  if(uScene==3 && vMat!=19){ vTile=int(aM.y+.5); vLand=uLands[vTile]; if(p.y>-1.) p.y+=vLand.x; }
  if(vMat==21){
    float t=fract(aM.y+uTime*.035); vAux=t;
    p+=vec3(t*t*20.+t*4., t*17., -t*5.)+n*(.7+t*4.6)*(1.+.22*sin(aM.y*40.+n.y*3.));
  }
  vec4 w=uM*vec4(p,1.); vP=w.xyz; vN=mat3(uM)*n;
  gl_Position=uVP*vec4(w.x,w.y*uMirror,w.z,1.);
}`

export const SHADOW_FS = COMMON + `
flat in int vMat; in float vAux; in vec3 vP;
void main(){ if(vMat==21||vMat==11||vMat==12||vMat==25) discard; }`

export const MESH_FS = COMMON + `
in vec3 vP, vN; flat in int vMat; in float vAux; flat in vec3 vLand; flat in int vTile;
uniform vec3 uEye, uSun, uPaint, uLivery; uniform mat4 uLight; uniform float uTime; uniform int uScene, uFinish;
const vec3 TINT[8]=vec3[8](vec3(.235,.330,.170),vec3(.330,.345,.175),vec3(.200,.330,.215),vec3(.365,.330,.190),vec3(.255,.325,.225),vec3(.400,.330,.165),vec3(.275,.350,.160),vec3(.345,.315,.215));
uniform vec4 uFoot; uniform vec2 uView; uniform sampler2DShadow uShadow; uniform sampler2D uMirrorTex;
out vec4 o;
const float PI=3.14159265;
float h21(vec2 p){ p=fract(p*vec2(123.34,456.21)); p+=dot(p,p+45.32); return fract(p.x*p.y); }
float noise(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f);
  return mix(mix(h21(i),h21(i+vec2(1,0)),f.x),mix(h21(i+vec2(0,1)),h21(i+vec2(1,1)),f.x),f.y); }
float fbm(vec2 p){ return noise(p)*.5+noise(p*2.1+3.)*.25+noise(p*4.3+7.)*.125+noise(p*8.7+1.)*.0625; }

float strip(float d,float e){ return smoothstep(e,-e,d); }
const vec3 HAZE0=vec3(.86,.75,.60), HAZE2=vec3(.76,.83,.87);
const vec3 COVE=vec3(.150,.196,.176);
// Radiance arriving from a direction. r blurs it for rough surfaces.
vec3 sky(vec3 d,float r){
  if(uScene==1){
    vec3 wall=mix(COVE,vec3(.030,.044,.041),smoothstep(-.02,.62,d.y));
    vec3 ground=vec3(.19,.24,.215);
    vec3 c=mix(ground,wall,smoothstep(-.03-r*.5,.03+r*.5,d.y));
    float e=.12+r*1.6;
    if(d.y>.02){ vec2 q=d.xz/d.y*3.4;
      c+=vec3(1.,.985,.95)*5.2*strip(abs(q.x)-3.4,e)*strip(abs(q.y)-.95,e)/(1.+r*2.2);
      c+=vec3(.9,.96,1.)*2.1*strip(abs(q.x)-4.4,e)*strip(abs(abs(q.y)-3.6)-.35,e)/(1.+r*2.); }
    vec2 s=d.xy/max(abs(d.z),.001)*5.;
    c+=vec3(1.,.97,.92)*1.5*strip(abs(s.x+1.)-3.6,e)*strip(abs(s.y-1.55)-.34,e*.6)/(1.+r*2.);
    return c;
  }
  float up=max(d.y,0.);
  vec3 hor=uScene==0?HAZE0:uScene==2?HAZE2:vec3(.62,.72,.74);
  vec3 zen=uScene==0?vec3(.26,.43,.62):uScene==2?vec3(.16,.36,.66):vec3(.20,.34,.42);
  vec3 c=mix(hor,zen,1.-exp(-up*4.2));
  if(uScene==2 && d.y>.0){ vec2 q=d.xz/(d.y+.12); float k=smoothstep(.42,.75,fbm(q*.9+uTime*.006)); c=mix(c,vec3(1.02),k*.75*smoothstep(.0,.18,d.y)*(1.-r)); }
  if(uScene==0 && d.y>0.){ vec2 q=d.xz/(d.y+.2); c=mix(c,vec3(1.,.90,.78),smoothstep(.40,.8,fbm(q*.8))*.45*smoothstep(0.,.2,d.y)*(1.-r)); }
  float g=max(dot(d,uSun),0.); c+=vec3(1.,.78,.5)*(pow(g,8.)*.22+pow(g,90.)*.6);
  vec3 low=uScene==0?vec3(.20,.21,.15):uScene==2?vec3(.17,.18,.17):vec3(.10,.17,.18);
  return mix(low,c,smoothstep(-.03-r*.6,.0+r*.6,d.y));
}
vec3 ambient(vec3 n){
  if(uScene==1) return mix(vec3(.16,.195,.178),vec3(.62,.64,.62),n.y*.5+.5)+vec3(.10)*abs(n.z);
  vec3 a=uScene==0?vec3(.44,.52,.62):uScene==2?vec3(.50,.58,.68):vec3(.52,.58,.60);
  vec3 b=uScene==0?vec3(.20,.18,.13):uScene==2?vec3(.17,.17,.15):vec3(.20,.24,.24);
  return mix(b,a,n.y*.5+.5);
}
float shade(vec3 p,vec3 n){
  vec4 l=uLight*vec4(p+n*(uScene==0?.22:uScene==3?.12:.012),1.); vec3 q=l.xyz*.5+.5;
  if(any(lessThan(q,vec3(0)))||any(greaterThan(q,vec3(1)))) return 1.;
  q.z-=.0008; float s=0., w=uScene==1?5.2:1.35; float a=h21(gl_FragCoord.xy)*6.283; mat2 m=mat2(cos(a),sin(a),-sin(a),cos(a));
  vec2 px=vec2(1./2048.)*w;
  for(int i=0;i<12;i++){ float t=(float(i)+.5)/12.; float b=float(i)*2.39996; s+=texture(uShadow,vec3(q.xy+m*vec2(cos(b),sin(b))*sqrt(t)*px*1.6,q.z)); }
  return s/12.;
}
float ggx(vec3 n,vec3 h,float r){ float a=r*r; a*=a; float d=dot(n,h); d=d*d*(a-1.)+1.; return a/(PI*d*d); }
vec3 lin(vec3 c){ return pow(c,vec3(2.2)); }

// Contact shadow of the car on the ground, from its footprint.
float under(vec2 p){
  vec2 c=vec2((uFoot.x+uFoot.y)*.5,0.), h=vec2((uFoot.x-uFoot.y)*.5-.25,uFoot.z-.12);
  vec2 q=abs(p-c)-h; float d=length(max(q,0.))+min(max(q.x,q.y),0.);
  return 1.-.86*exp(-pow(max(d+.12,0.)*2.4,1.15));
}

void main(){
  vec3 V=normalize(uEye-vP), N=normalize(vN); if(dot(N,V)<0.) N=-N;
  float dist=length(uEye-vP);
  vec3 base=vec3(.5), glow=vec3(0); float metal=0., rough=.6, coat=0., haze=.02, ao=1., spec=1.;
  float grime=noise(vP.xz*.9+vP.y*1.7);
  int m=vMat;
  if(m==0){ base=lin(uPaint); rough=.42; coat=1.; float face=max(dot(N,V),0.);
    if(uFinish==0){ // varnish: brush marks and a soft, uneven shine
      base*=.86+.2*noise(vec2(vP.x*2.2+vP.z*2.,vP.y*70.+vP.z*24.)); rough=.6; coat=.4; haze=.45; }
    else if(uFinish==2){ // flakes lie flat, so the colour is brightest seen square on
      base=(base+.018)*mix(.62,1.5,face*face); metal=.6; rough=.36;
      if(uScene==1){ vec3 q=vP*300.; float seen=clamp(1.4-length(fwidth(q))*.55,0.,1.); vec3 c=floor(q); base*=1.+seen*(h21(c.xy+c.z*7.3)-.45)*1.3; } }
    else if(uFinish==3){ // pearl: a second colour at the edges
      vec3 edge=mix(mix(base,base.brg,.2),vec3(.62,.60,.72),.16); base=mix(edge,base*1.1+.01,smoothstep(.05,.6,face)); metal=.25; rough=.3; }
    else if(uFinish==4){ rough=.62; coat=0.; spec=.8; } }
  else if(m==1){ base=vec3(.86,.87,.88); metal=1.; rough=.07; }
  else if(m==2){ base=vec3(.012,.016,.017); rough=.05; coat=1.; if(uScene==0){ base=vec3(.05,.09,.10);} }
  else if(m==3){ base=vec3(.018); rough=.82; spec=.5; }
  else if(m==4){ base=vec3(.012); rough=.7; spec=.5; }
  else if(m==5){ base=vec3(.93,.66,.26); metal=1.; rough=.16; }
  else if(m==6){ base=vec3(.17,.065,.03); rough=.5; }
  else if(m==7){ float rib=.5+.5*sin((abs(N.x)>abs(N.z)?vP.z:vP.x)*260.); base=mix(vec3(.16,.17,.17),vec3(.78,.80,.79),rib*.55+.2); rough=.14; metal=.6; coat=1.; glow=vec3(1.,.94,.82)*(uScene==2?.42:.07); }
  else if(m==8){ base=vec3(.45,.012,.01); rough=.12; coat=1.; glow=vec3(.5,.02,.01)*.35; }
  else if(m==9){ base=vec3(.82,.81,.76); rough=.7; }
  else if(m==10){ float g=noise(vec2(vP.x*3.+vP.z*2.,vP.y*40.+vP.z*46.)); base=mix(vec3(.30,.15,.06),vec3(.48,.28,.12),g); rough=.5; }
  else if(m==23){ base=vec3(.72,.73,.74); metal=1.; rough=.24; }
  else if(m==12){ // grass
    float a=fbm(vP.xz*.045), b=noise(vP.xz*.9); base=mix(vec3(.105,.155,.045),vec3(.205,.215,.075),a*1.3)*(.82+.3*b); rough=.95; spec=.15; }
  else if(m==13){ base=vec3(.088,.087,.083)*(.8+.45*fbm(vP.xz*.35))*(.92+.16*noise(vP.xz*5.)); rough=.85; spec=.4; }
  else if(m==14){ base=vec3(.55,.52,.46)*(.86+.2*fbm(vP.xz*.3+vP.y*.4)); rough=.85; spec=.4; }
  else if(m==15){ // brick
    vec2 q=vec2(abs(N.x)>abs(N.z)?vP.z:vP.x,vP.y)*vec2(1.6,4.); q.x+=.5*mod(floor(q.y),2.);
    float f=clamp(1.6-fwidth(q.y)*1.6,0.,1.); vec2 c=abs(fract(q)-.5); float mortar=max(smoothstep(.44,.5,c.x),smoothstep(.40,.5,c.y))*f;
    base=mix(vec3(.30,.105,.062)*(.72+.6*mix(.5,h21(floor(q)),f))*(.8+.35*fbm(vP.xz*.2+vP.y*.2)),vec3(.42,.36,.30),mortar*.6); rough=.9; spec=.3; }
  else if(m==16){ base=vec3(.105,.115,.115)*(.85+.3*fbm(vP.xz*.5)); rough=.6; }
  else if(m==17){ vec2 q=vec2(abs(N.x)>abs(N.z)?vP.z:vP.x,vP.y); vec2 cell=floor(q/vec2(2.4,3.5)); float lit=step(.63,h21(cell+floor(vP.zx*.05)));
    vec2 b=abs(fract(q/vec2(.8,1.2))-.5); float bar=max(smoothstep(.45,.49,b.x),smoothstep(.46,.49,b.y))*clamp(1.5-fwidth(q.x)*3.,0.,1.);
    base=mix(vec3(.03,.045,.05),vec3(.35,.34,.3),bar); rough=.08; coat=1.-bar; glow=vec3(1.,.62,.26)*lit*.55*(1.-bar); }
  else if(m==18){ float a=noise(vP.xz*1.7+vP.y*2.1); base=mix(vec3(.055,.095,.028),vec3(.16,.19,.055),a)*(.7+.5*smoothstep(1.,7.,vP.y)); rough=.95; spec=.15; }
  else if(m==22){ base=lin(uLivery); rough=.45; coat=.35; }
  else if(m==24){ base=vec3(.72,.71,.66); rough=.8; }
  else if(m==20){ // land
    float tile=h21(floor(vP.xz*vec2(1.,1.155)+.5)), shift=vLand.z;
    vec3 paper=mix(TINT[vTile],TINT[vTile]*1.22+.012,tile)+vec3(.10,.10,.06)*shift;
    base=mix(paper,lin(uLivery)*.92+.03,clamp(pow(vLand.y,.75)*1.05,0.,.94)); rough=.7; spec=.5; }
  else if(m==19){ float w=fbm(vP.xz*.12+uTime*.01); base=mix(vec3(.018,.070,.082),vec3(.030,.098,.106),w); N=normalize(N+vec3(noise(vP.xz*2.+uTime*.25)-.5,0.,noise(vP.zx*2.-uTime*.2)-.5)*.05); rough=.35; }
  else if(m==21){ // smoke
    float e=abs(dot(normalize(vN),V)); float a=smoothstep(.05,.95,e)*(1.-vAux)*smoothstep(0.,.08,vAux)*.42;
    vec3 c=mix(vec3(.20,.19,.18),vec3(.74,.69,.62),smoothstep(0.,.6,vAux))*(.75+.35*max(dot(N,uSun),0.));
    o=vec4(c*a,a); return; }
  else if(m==25){ vec3 R=reflect(-V,N); float f=.05+.95*pow(1.-max(dot(N,V),0.),5.); float a=.10+f*.8; o=vec4(sky(R,.02)*f+vec3(.03,.05,.045)*.4,a); return; }
  else if(m==11 && uScene==1){
    float u=under(vP.xz); float far=length(vP.xz*vec2(.8,1.)); vec3 c=mix(vec3(.30,.365,.33),COVE,smoothstep(1.,8.5,far)); float s=shade(vP,N);
    c*=mix(.55,1.,s)*mix(.05,1.,u);
    vec2 uv=gl_FragCoord.xy/uView; float f=pow(1.-max(V.y,0.),3.5);
    // Soften the mirror image in a small disc, wider with distance from the tyres.
    vec4 r=vec4(0); float spin=h21(gl_FragCoord.xy)*6.283; vec2 px=1./uView*uView.y/900.;
    for(int i=0;i<12;i++){ float a=float(i)*2.39996+spin; r+=textureLod(uMirrorTex,uv+vec2(cos(a),sin(a))*sqrt((float(i)+.5)/12.)*px*7.,1.); }
    r/=12.; c=mix(c,r.rgb/max(r.a,.001),r.a*(.10+.42*f));
    o=vec4(c,1.); return; }
  else if(m==11){ // test road
    float x=vP.x+uTime*17.; vec2 q=vec2(x,vP.z); float az=abs(vP.z);
    vec3 road=vec3(.095,.094,.09)*(.82+.4*fbm(q*vec2(.25,1.4)))*(.9+.2*noise(q*vec2(3.,9.)));
    float dash=step(fract(x/9.),.42)*smoothstep(.07,.05,abs(vP.z-2.1)), edge=smoothstep(.07,.05,abs(az-4.4));
    road=mix(road,vec3(.66,.64,.56),max(dash,edge)*.85);
    vec3 grass=mix(vec3(.13,.17,.05),vec3(.27,.25,.09),fbm(q*.16)*1.3)*(.75+.5*noise(q*vec2(1.5,2.4)));
    base=mix(road,grass,smoothstep(4.9,5.25,az)); rough=.9; spec=.3; ao=under(vP.xz);
  }
  if(m<=10||m==23){ float k=uScene==1||uScene==2?smoothstep(.0,.55,vP.y):1.; ao*=mix(mix(.35,.9,step(0.,N.y)),1.,k); }
  if(uScene==0&&(m==14||m==15||m==17||m==22)) ao*=mix(.55,1.,smoothstep(0.,4.5,vP.y));
  if(uScene==3&&m==20) ao*=mix(.35,1.,smoothstep(-.7,vLand.x-.02,vP.y));

  vec3 L=uSun,H=normalize(L+V),R=reflect(-V,N); float nl=max(dot(N,L),0.),nv=max(dot(N,V),.001),vh=max(dot(V,H),0.);
  vec3 sun=uScene==1?vec3(1.15,1.12,1.05):uScene==0?vec3(3.5,2.75,1.9):uScene==2?vec3(3.3,3.05,2.7):vec3(2.5,2.35,2.05);
  float sh=nl>0.?shade(vP,N):0.;
  vec3 f0=mix(vec3(.04)*spec,base,metal);
  vec3 F=f0+(max(vec3(1.-rough),f0)-f0)*pow(1.-nv,5.);
  vec3 Fs=f0+(1.-f0)*pow(1.-vh,5.);
  vec3 c=base*(1.-metal)*(sun*nl*sh/PI*1.35+ambient(N)*ao);
  c+=sun*nl*sh*Fs*min(ggx(N,H,max(rough,.12)),24.)*.25;
  c+=sky(R,rough)*F*mix(ao,1.,metal*.4)*(metal>0.?1.:spec);
  if(coat>0.){ float fc=.04+.96*pow(1.-nv,5.); c=c*(1.-fc*coat)+sky(R,haze)*fc*coat*mix(ao,1.,.3); c+=sun*nl*sh*min(ggx(N,H,.08+haze),40.)*.05*coat; }
  c+=glow;
  if(uScene==0){ float f=1.-exp(-pow(max(dist-length(uEye)*1.12,0.)/260.,1.5)); f=max(f,smoothstep(150.,390.,length(vP.xz))); c=mix(c,HAZE0,f); }
  if(uScene==2){ float f=1.-exp(-pow(max(dist-10.,0.)/120.,1.6)); c=mix(c,HAZE2,f); }
  if(uScene==3){ float f=smoothstep(40.,105.,length(vP.xz-vec2(0.,2.))); c=mix(c,vec3(.036,.095,.104),f); }
  o=vec4(c,1.);
}`

export const FULL_VS = COMMON + `out vec2 uv; void main(){ uv=vec2(gl_VertexID==1?2.:0.,gl_VertexID==2?2.:0.); gl_Position=vec4(uv*2.-1.,1.,1.); }`

// The far background reuses the sky function by rebuilding the view ray.
export const SKY_FS = MESH_FS.replace(/in vec3 vP, vN;.*\n/, 'in vec2 uv; uniform mat4 uInv;\n')
  .replace(/float shade[\s\S]*$/, `void main(){ vec4 p=uInv*vec4(uv*2.-1.,1.,1.); vec3 d=normalize(p.xyz/p.w-uEye); if(uScene==1) d.y=max(d.y,0.); 
  vec3 c; if(uScene==1){ c=mix(COVE,vec3(.030,.044,.041),smoothstep(.0,.62,d.y)); } else { d.y=max(d.y,0.); c=sky(d,0.); } o=vec4(c,1.); }`)

export const DOWN_FS = COMMON + `in vec2 uv; uniform sampler2D uT; uniform vec2 uPx; uniform float uCut; out vec4 o;
void main(){ vec3 c=vec3(0); for(int i=0;i<4;i++){ vec2 d=vec2(i&1,i>>1)*2.-1.; vec3 s=min(texture(uT,uv+d*uPx).rgb,vec3(12.)); float l=max(s.r,max(s.g,s.b)); c+=s*max(l-uCut,0.)/max(l,.001); } o=vec4(c*.25,1.); }`

export const UP_FS = COMMON + `in vec2 uv; uniform sampler2D uT; uniform vec2 uPx; out vec4 o;
void main(){ vec3 c=vec3(0); for(int i=0;i<8;i++){ float a=float(i)*.785; c+=texture(uT,uv+vec2(cos(a),sin(a))*uPx*1.6).rgb; } o=vec4(c/8.,1.); }`

export const FINAL_FS = COMMON + `in vec2 uv; uniform sampler2D uT, uB; uniform float uFade, uTime; out vec4 o;
vec3 aces(vec3 x){ return clamp((x*(2.51*x+.03))/(x*(2.43*x+.59)+.14),0.,1.); }
void main(){ vec3 c=texture(uT,uv).rgb+texture(uB,uv).rgb*.35; vec2 q=uv-.5; c*=1.-dot(q,q)*.42;
  c=pow(aces(c*.98),vec3(1./2.2)); c+=(fract(sin(dot(gl_FragCoord.xy,vec2(12.9898,78.233)))*43758.5453)-.5)/255.;
  o=vec4(mix(vec3(.082,.145,.122),c,uFade),1.); }`

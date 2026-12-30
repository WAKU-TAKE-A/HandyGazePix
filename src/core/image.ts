import type { PreprocessGroup, PreprocessStep, RasterImage, Roi, RunLengthRegion } from './types';
import { assertColorInput, channelsFromSteps, computeResizeSize, hasEnabledSteps, scaleRegion } from './domain';
import { polylineLengths, profileRoiError, summarizeProfile, type ProfilePoint } from './profile';
import { filterRegionRuns, labelRegionRuns, materializeComponents, regionContains, regionFromSortedRuns, regionHoles, regionIntersection, regionPerimeter, regionTranslate, regionUnionAll, roiToRegion } from './region';
export const cloneRaster=(im:RasterImage):RasterImage=>({width:im.width,height:im.height,data:new Uint8ClampedArray(im.data),domain:im.domain,channels:im.channels});
/** X-intervals [x0,x1) of the domain on row y, intersected with
 * [x0,x1). No domain = the whole interval. Measurement loops iterate
 * these spans so domain-outside pixels are never even read; the row
 * lookup is a binary search over occupied rows, once per row. */
function domainSpans(domain:RunLengthRegion|undefined,y:number,x0:number,x1:number):[number,number][]{
  if(x1<=x0)return[];
  if(!domain)return[[x0,x1]];
  let lo=0,hi=domain.rowYs.length-1,k=-1;
  while(lo<=hi){const mid=(lo+hi)>>1;if(domain.rowYs[mid]<y)lo=mid+1;else if(domain.rowYs[mid]>y)hi=mid-1;else{k=mid;break}}
  if(k<0)return[];
  const out:[number,number][]=[];
  for(let r=domain.rowStarts[k];r<domain.rowStarts[k+1];r++){
    const a=Math.max(x0,domain.runs[r*3+1]),b=Math.min(x1,domain.runs[r*3+2]);
    if(b>a)out.push([a,b]);
  }
  return out;
}
export const grayAt=(im:RasterImage,x:number,y:number)=>{const i=(y*im.width+x)*4;return (im.data[i]+im.data[i+1]+im.data[i+2])/3};
const clamp=(v:number,a:number,b:number)=>Math.max(a,Math.min(b,v));
export function demoRaster(width=320,height=240):RasterImage{const data=new Uint8ClampedArray(width*height*4);for(let y=0;y<height;y++)for(let x=0;x<width;x++){const i=(y*width+x)*4;const circle=(x-160)**2+(y-120)**2<55**2;const bar=x>225&&x<255&&y>45&&y<195;const v=circle?45:bar?210:165+Math.round(25*Math.sin(x/28));data[i]=v;data[i+1]=circle?90:v;data[i+2]=circle?170:v;data[i+3]=255}return{width,height,data}}
function boxBlur(im:RasterImage,r:number,ry=r):RasterImage{const out=cloneRaster(im);for(let y=0;y<im.height;y++)for(let x=0;x<im.width;x++){let s=[0,0,0],n=0;for(let yy=Math.max(0,y-ry);yy<=Math.min(im.height-1,y+ry);yy++)for(let xx=Math.max(0,x-r);xx<=Math.min(im.width-1,x+r);xx++){const i=(yy*im.width+xx)*4;s[0]+=im.data[i];s[1]+=im.data[i+1];s[2]+=im.data[i+2];n++}const o=(y*im.width+x)*4;out.data[o]=s[0]/n;out.data[o+1]=s[1]/n;out.data[o+2]=s[2]/n}return out}
// Simulation-path equivalents of the OpenCV preprocess steps added
// 2026-12-19 (grayscale methods, auto-threshold). Settings must not be
// silently ignored here either: method/type/maxval/offset all take effect.
function channelValue(r:number,g:number,b:number,ch:string):number{
  if(ch==='R')return r; if(ch==='G')return g; if(ch==='B')return b;
  const mx=Math.max(r,g,b),mn=Math.min(r,g,b),d=mx-mn;
  if(ch==='V')return mx;
  if(ch==='S')return mx?d/mx*255:0;
  let h=0;
  if(d){if(mx===r)h=((g-b)/d)%6;else if(mx===g)h=(b-r)/d+2;else h=(r-g)/d+4;h*=60;if(h<0)h+=360}
  return h/2; // OpenCV hue unit 0-179
}
function grayscaleValue(r:number,g:number,b:number,method:string,offset:number):number{
  switch(method){
    case 'weighted': return 0.299*r+0.587*g+0.114*b;
    case 'R': case 'G': case 'B': case 'H': case 'S': case 'V':
      return channelValue(r,g,b,method);
    case 'R-G': return r-g+offset;
    case 'G-B': return g-b+offset;
    case 'B-R': return b-r+offset;
    default: return (r+g+b)/3; // mean: simple average, the standing rule
  }
}
// Zack et al. triangle threshold on the gray histogram: line from the
// histogram peak to the far end (zero point just past the last non-empty
// bin on the longer side); threshold is the bin farthest from that line.
export function triangleThreshold(values:number[]):number{
  const hist=new Array(256).fill(0);
  for(const v of values)hist[Math.max(0,Math.min(255,Math.round(v)))]++;
  let lo=0; while(lo<255&&hist[lo]===0)lo++;
  let hi=255; while(hi>0&&hist[hi]===0)hi--;
  if(lo>=hi)return lo;
  let peak=lo; for(let i=lo;i<=hi;i++)if(hist[i]>hist[peak])peak=i;
  const flip=peak-lo<hi-peak; // work on the longer side, peak at right
  const at=(i:number)=>hist[flip?255-i:i];
  const p=flip?255-peak:peak;
  const end=(flip?255-hi:lo)-1; // zero point past the far end
  let best=-1,threshold=p;
  for(let i=Math.max(0,end);i<=p;i++){
    // Perpendicular distance numerator for point (i, at(i)) to the line
    // through (end, 0) and (p, at(p)); the denominator is constant.
    const dist=Math.abs(at(p)*(i-end)-(p-end)*at(i));
    if(dist>best){best=dist;threshold=i}
  }
  return flip?255-threshold:threshold;
}
function thresholdValue(g:number,t:number,maxval:number,type:string):number{
  switch(type){
    case 'THRESH_BINARY_INV': return g>t?0:maxval;
    case 'THRESH_TRUNC': return g>t?t:g;
    case 'THRESH_TOZERO': return g>t?g:0;
    case 'THRESH_TOZERO_INV': return g>t?0:g;
    default: return g>t?maxval:0; // THRESH_BINARY
  }
}
/** Color-dependent steps on a 1-channel image are a reasoned error:
 * there is no R/G/B/H/S/V left to extract or difference, and the gray
 * value must not be silently reinterpreted as a color. Grayscale
 * mean/weighted on 1ch is the identity on the gray value and stays
 * allowed. */
function assertStepColorInput(step:PreprocessStep,channels:1|3):void{
  const p=step.params;
  if(step.type==='color-extract')assertColorInput(channels,'色抽出（color-extract）');
  else if(step.type==='channel-extract')assertColorInput(channels,`チャンネル抽出（channel-extract: ${String(p.channel??'R')}）`);
  else if(step.type==='grayscale'){
    const method=String(p.method??'mean');
    if(method!=='mean'&&method!=='weighted')assertColorInput(channels,`グレースケール化（grayscale method=${method}）`);
  }
}
/** Apply preprocess steps to a raster (simulation path). Tracks the
 * channel count: grayscale/threshold/auto-threshold/edge/
 * channel-extract/color-extract/range-threshold make the image
 * 1-channel and it never goes back to color. `domain` (default:
 * input.domain) limits the threshold histogram to valid pixels, and
 * outside-domain pixels are blanked (0) before every step so
 * neighbourhood steps never read invalid raw pixels. */
export function applyPreprocess(input:RasterImage,steps:PreprocessStep[]=[],domain?:RunLengthRegion):RasterImage{
  let im=cloneRaster(input);
  if(domain)im.domain=domain;
  let channels:1|3=im.channels??3;
  // Outside the domain is invalid/blank: zero it before every step so
  // neighbourhood steps (blur / median / morphology / edge / ...)
  // never read raw invalid pixels into valid ones, and a step that
  // writes outside (invert etc.) cannot leak back in at the next step.
  // Blank is value-independent (0), matching the native path.
  const blankOutsideDomain=()=>{
    if(!im.domain)return;
    for(let y=0;y<im.height;y++){
      let x=0;
      for(const[sx0,sx1]of domainSpans(im.domain,y,0,im.width)){
        for(;x<sx0;x++){const i=(y*im.width+x)*4;im.data[i]=im.data[i+1]=im.data[i+2]=0}
        x=Math.max(x,sx1);
      }
      for(;x<im.width;x++){const i=(y*im.width+x)*4;im.data[i]=im.data[i+1]=im.data[i+2]=0}
    }
  };
  for(const step of steps){
    if(step.enabled===false)continue;
    blankOutsideDomain();
    assertStepColorInput(step,channels);
    const p=step.params;
    if(step.type==='median'){const k0=Math.max(1,Math.round(Number(p.ksize??3)));const k=k0%2===0?k0+1:k0;const r=Math.floor(k/2);const src=cloneRaster(im);const grayOnly=k>5;for(let y=0;y<im.height;y++)for(let x=0;x<im.width;x++){const vals:number[][]=[[],[],[]];for(let yy=Math.max(0,y-r);yy<=Math.min(im.height-1,y+r);yy++)for(let xx=Math.max(0,x-r);xx<=Math.min(im.width-1,x+r);xx++){const i=(yy*im.width+xx)*4;if(grayOnly)vals[0].push((src.data[i]+src.data[i+1]+src.data[i+2])/3);else{vals[0].push(src.data[i]);vals[1].push(src.data[i+1]);vals[2].push(src.data[i+2])}}const o=(y*im.width+x)*4;const med=(a:number[])=>{a.sort((u,v)=>u-v);return a[Math.floor(a.length/2)]};if(grayOnly){const v=med(vals[0]);im.data[o]=im.data[o+1]=im.data[o+2]=v}else{im.data[o]=med(vals[0]);im.data[o+1]=med(vals[1]);im.data[o+2]=med(vals[2])}}}
    else if(step.type==='blur')im=boxBlur(im,Math.max(0,Math.floor(Number(p.ksize_x??3)/2)),Math.max(0,Math.floor(Number(p.ksize_y??3)/2)));
    else if(step.type==='resize'){
      const{width:outW,height:outH}=computeResizeSize(im.width,im.height,p);
      const outData=new Uint8ClampedArray(outW*outH*4);
      for(let y=0;y<outH;y++){
        const sy=Math.max(0,Math.min(im.height-1,((y+0.5)*im.height)/outH-0.5));
        const y0=Math.floor(sy),y1=Math.min(im.height-1,y0+1),fy=sy-y0;
        for(let x=0;x<outW;x++){
          const sx=Math.max(0,Math.min(im.width-1,((x+0.5)*im.width)/outW-0.5));
          const x0=Math.floor(sx),x1=Math.min(im.width-1,x0+1),fx=sx-x0;
          const i00=(y0*im.width+x0)*4,i10=(y0*im.width+x1)*4,i01=(y1*im.width+x0)*4,i11=(y1*im.width+x1)*4;
          const o=(y*outW+x)*4;
          for(let c=0;c<3;c++){
            const top=im.data[i00+c]*(1-fx)+im.data[i10+c]*fx;
            const bot=im.data[i01+c]*(1-fx)+im.data[i11+c]*fx;
            outData[o+c]=Math.round(top*(1-fy)+bot*fy);
          }
          outData[o+3]=255;
        }
      }
      im={width:outW,height:outH,data:outData,domain:im.domain?scaleRegion(im.domain,outW,outH):undefined,channels:im.channels};
    }
    else if(step.type==='smoothed-difference'){const a=boxBlur(im,Math.max(0,Math.floor(Number(p.small_ksize_x??3)/2)));const b=boxBlur(im,Math.max(0,Math.floor(Number(p.large_ksize_x??31)/2)));const off=Number(p.offset??128);for(let i=0;i<im.data.length;i+=4){const v=clamp(a.data[i]-b.data[i]+off,0,255);im.data[i]=im.data[i+1]=im.data[i+2]=v}}
    else if(step.type==='threshold'||step.type==='auto-threshold'){
      const grays:number[]=[];const histValues:number[]=[];
      for(let y=0;y<im.height;y++){
        const spans=domainSpans(im.domain,y,0,im.width);let si=0;
        for(let x=0;x<im.width;x++){
          const g=grayAt(im,x,y);grays.push(g);
          while(si<spans.length&&x>=spans[si][1])si++;
          if(si<spans.length&&x>=spans[si][0])histValues.push(g);
        }
      }
      let t=Number(p.thresh??125);let type=String(p.type??'THRESH_BINARY');
      if(step.type==='auto-threshold'){t=String(p.method??'OTSU')==='TRIANGLE'?triangleThreshold(histValues):otsuThreshold(histValues)}
      else if(type==='THRESH_OTSU'){t=otsuThreshold(histValues);type='THRESH_BINARY'}
      else if(type==='THRESH_OTSU_INV'){t=otsuThreshold(histValues);type='THRESH_BINARY_INV'}
      else if(type==='THRESH_TRIANGLE'){t=triangleThreshold(histValues);type='THRESH_BINARY'}
      const maxval=Number(p.maxval??255);
      for(let k=0;k<grays.length;k++){const i=k*4;const v=thresholdValue(grays[k],t,maxval,type);im.data[i]=im.data[i+1]=im.data[i+2]=v}
    }
    else if(step.type==='range-threshold'){const lo=Number(p.min??0),hi=Number(p.max??128),iv=Number(p.insideValue??255),ov=Number(p.outsideValue??0);for(let y=0;y<im.height;y++)for(let x=0;x<im.width;x++){const i=(y*im.width+x)*4;const g=grayAt(im,x,y);const v=g>=lo&&g<=hi?iv:ov;im.data[i]=im.data[i+1]=im.data[i+2]=v}}
    else if(step.type==='min-filter'||step.type==='max-filter'){const rx=Math.floor(Number(p.ksize_x??3)/2),ry=Math.floor(Number(p.ksize_y??3)/2);for(let it=0;it<Number(p.iterations??1);it++){const src=cloneRaster(im);for(let y=0;y<im.height;y++)for(let x=0;x<im.width;x++){let v=step.type==='min-filter'?255:0;for(let yy=Math.max(0,y-ry);yy<=Math.min(im.height-1,y+ry);yy++)for(let xx=Math.max(0,x-rx);xx<=Math.min(im.width-1,x+rx);xx++){const g=grayAt(src,xx,yy);v=step.type==='min-filter'?Math.min(v,g):Math.max(v,g)}const i=(y*im.width+x)*4;im.data[i]=im.data[i+1]=im.data[i+2]=v}}}
    else if(step.type==='grayscale'){const method=String(p.method??'mean');const offset=Number(p.offset??128);for(let i=0;i<im.data.length;i+=4){const v=grayscaleValue(im.data[i],im.data[i+1],im.data[i+2],method,offset);im.data[i]=im.data[i+1]=im.data[i+2]=v}}
    else if(step.type==='channel-extract'){const ch=String(p.channel??'R');for(let i=0;i<im.data.length;i+=4){const v=channelValue(im.data[i],im.data[i+1],im.data[i+2],ch);im.data[i]=im.data[i+1]=im.data[i+2]=v}}
    else if(step.type==='invert'){for(let i=0;i<im.data.length;i+=4){im.data[i]=255-im.data[i];im.data[i+1]=255-im.data[i+1];im.data[i+2]=255-im.data[i+2]}}
    else if(step.type==='contrast'){const f=Number(p.factor??1.2),beta=Number(p.beta??0);for(let i=0;i<im.data.length;i+=4)for(let c=0;c<3;c++)im.data[i+c]=clamp(Math.abs(im.data[i+c]*f+beta),0,255)} // convertScaleAbs parity with native
    else if(step.type==='morphology'||step.type==='bilateral'){
      // Simulation equivalents (were silently ignored before the mask
      // audit). Morphology: per-channel min/max over the structuring
      // element (rect/cross/ellipse), composed for open/close/
      // gradient/tophat/blackhat, iterations applied. Bilateral:
      // spatial+range weighted average per channel.
      const morph=(src:RasterImage,mode:'erode'|'dilate'):RasterImage=>{
        const kx=Math.max(1,Math.round(Number(p.ksize_x??3))),ky=Math.max(1,Math.round(Number(p.ksize_y??3)));
        const rx=Math.floor(kx/2),ry=Math.floor(ky/2),shape=String(p.shape??'MORPH_RECT');
        const out=cloneRaster(src);
        for(let y=0;y<src.height;y++)for(let x=0;x<src.width;x++){
          const acc=[mode==='erode'?255:0,mode==='erode'?255:0,mode==='erode'?255:0];
          for(let yy=y-ry;yy<=y+ry;yy++)for(let xx=x-rx;xx<=x+rx;xx++){
            if(xx<0||yy<0||xx>=src.width||yy>=src.height)continue;
            if(shape==='MORPH_CROSS'&&xx!==x&&yy!==y)continue;
            if(shape==='MORPH_ELLIPSE'&&rx>0&&ry>0&&((xx-x)/rx)**2+((yy-y)/ry)**2>1)continue;
            const i=(yy*src.width+xx)*4;
            for(let c=0;c<3;c++)acc[c]=mode==='erode'?Math.min(acc[c],src.data[i+c]):Math.max(acc[c],src.data[i+c]);
          }
          const o=(y*src.width+x)*4;out.data[o]=acc[0];out.data[o+1]=acc[1];out.data[o+2]=acc[2];
        }
        return out;
      };
      if(step.type==='morphology'){
        const op=String(p.operation??'MORPH_ERODE');
        const iterations=Math.max(1,Math.round(Number(p.iterations??1)));
        const once=(src:RasterImage):RasterImage=>{
          if(op==='MORPH_ERODE')return morph(src,'erode');
          if(op==='MORPH_DILATE')return morph(src,'dilate');
          if(op==='MORPH_OPEN')return morph(morph(src,'erode'),'dilate');
          if(op==='MORPH_CLOSE')return morph(morph(src,'dilate'),'erode');
          const out=cloneRaster(src);
          const base=op==='MORPH_GRADIENT'?null
            :op==='MORPH_TOPHAT'?morph(morph(src,'erode'),'dilate')
            :morph(morph(src,'dilate'),'erode'); // MORPH_BLACKHAT
          const dil=op==='MORPH_GRADIENT'?morph(src,'dilate'):null;
          const ero=op==='MORPH_GRADIENT'?morph(src,'erode'):null;
          for(let i=0;i<src.data.length;i+=4)for(let c=0;c<3;c++){
            out.data[i+c]=op==='MORPH_GRADIENT'?clamp(dil!.data[i+c]-ero!.data[i+c],0,255)
              :op==='MORPH_TOPHAT'?clamp(src.data[i+c]-base!.data[i+c],0,255)
              :clamp(base!.data[i+c]-src.data[i+c],0,255);
          }
          return out;
        };
        for(let it=0;it<iterations;it++)im=once(im);
      }else{
        const diameter=Math.max(0,Math.round(Number(p.diameter??5)));
        const r=diameter>0?Math.floor(diameter/2):Math.max(1,Math.round(Number(p.sigmaSpace??8)*1.5));
        const sigmaColor=Math.max(1,Number(p.sigmaColor??15)),sigmaSpace=Math.max(1,Number(p.sigmaSpace??8));
        const src=cloneRaster(im);
        for(let y=0;y<im.height;y++)for(let x=0;x<im.width;x++){
          const o=(y*im.width+x)*4;const acc=[0,0,0];let wsum=0;
          for(let yy=Math.max(0,y-r);yy<=Math.min(im.height-1,y+r);yy++)for(let xx=Math.max(0,x-r);xx<=Math.min(im.width-1,x+r);xx++){
            const i=(yy*im.width+xx)*4;
            const dColor=Math.hypot(src.data[i]-src.data[o],src.data[i+1]-src.data[o+1],src.data[i+2]-src.data[o+2]);
            const w=Math.exp(-((xx-x)**2+(yy-y)**2)/(2*sigmaSpace*sigmaSpace)-dColor*dColor/(2*sigmaColor*sigmaColor));
            wsum+=w;for(let c=0;c<3;c++)acc[c]+=w*src.data[i+c];
          }
          for(let c=0;c<3;c++)im.data[o+c]=acc[c]/Math.max(1e-9,wsum);
        }
      }
    }
    else if(step.type==='edge'){const src=cloneRaster(im);for(let y=1;y<im.height-1;y++)for(let x=1;x<im.width-1;x++){const gx=grayAt(src,x+1,y)-grayAt(src,x-1,y);const gy=grayAt(src,x,y+1)-grayAt(src,x,y-1);const v=clamp(Math.hypot(gx,gy),0,255);const i=(y*im.width+x)*4;im.data[i]=im.data[i+1]=im.data[i+2]=v}}
    else if(step.type==='color-extract'){const hue=Number(p.hue??0);for(let i=0;i<im.data.length;i+=4){const max=Math.max(im.data[i],im.data[i+1],im.data[i+2]);const min=Math.min(im.data[i],im.data[i+1],im.data[i+2]);const sat=max? (max-min)/max:0;const v=sat>0.25&&Math.abs(max-hue)<180?max:0;im.data[i]=im.data[i+1]=im.data[i+2]=v}}
    else throw new Error(`未対応の前処理です: ${step.type}`);
    channels=channelsFromSteps([step],channels);
  }
  im.channels=channels;
  return im;
}
/** Apply preprocess groups in order under domain semantics. A group
 * with ROIs and enabled steps restricts the domain to
 * domain ∩ union(ROIs): the domain only ever narrows, and a later
 * wider ROI never revives invalid pixels. Steps run on each ROI's
 * bounding crop (each from the group-input snapshot; overlapping ROIs
 * are parallel and the later one wins), so neighborhood steps do not
 * see outside the crop, and the
 * threshold histogram sees only domain ∩ ROI. Results are written
 * back only into ROI ∩ domain-before pixels; outside-domain values
 * are unspecified and never measured. A group without ROIs applies to
 * the full frame and leaves the domain unchanged; a group with only
 * disabled steps restricts nothing. The result carries the final
 * domain and channel count. */
export function applyPreprocessGroups(input:RasterImage,groups:PreprocessGroup[]=[]):RasterImage{
  let im=cloneRaster(input);
  let domain=input.domain;
  let channels:1|3=input.channels??3;
  for(const group of groups){
    if(!hasEnabledSteps(group.steps))continue;
    if(!group.rois?.length){
      im=applyPreprocess(im,group.steps);
      domain=im.domain;channels=im.channels??channels;
      continue;
    }
    const domainBefore=domain;
    const channelsBefore=channels;
    // Validate color-dependence and settle the resulting channel count
    // once for the group (each ROI crop starts from channelsBefore:
    // its pixels are pre-group data, except overlaps). This also
    // errors when every ROI crop is empty.
    let ch=channelsBefore;
    for(const step of group.steps){
      if(step.enabled===false)continue;
      assertStepColorInput(step,ch);
      ch=channelsFromSteps([step],ch);
    }
    channels=ch;
    const union=regionUnionAll(group.rois.map(roi=>roiToRegion(roi,im.width,im.height)),im.width,im.height);
    // Each ROI is processed from the group-input snapshot (parallel ROIs,
    // matching the native path); where ROIs overlap, the later ROI wins.
    const snapshot=cloneRaster(im);
    for(const roi of group.rois){
      const b=roiBounds(im,roi);
      if(b.x1<=b.x0||b.y1<=b.y0)continue;
      const crop:RasterImage={width:b.x1-b.x0,height:b.y1-b.y0,data:new Uint8ClampedArray((b.x1-b.x0)*(b.y1-b.y0)*4),channels:channelsBefore};
      for(let y=b.y0;y<b.y1;y++)crop.data.set(snapshot.data.subarray((y*im.width+b.x0)*4,(y*im.width+b.x1)*4),(y-b.y0)*crop.width*4);
      const roiRegion=roiToRegion(roi,im.width,im.height);
      crop.domain=regionTranslate(domainBefore?regionIntersection(domainBefore,roiRegion):roiRegion,-b.x0,-b.y0,crop.width,crop.height);
      const processed=applyPreprocess(crop,group.steps);
      for(let y=b.y0;y<b.y1;y++)for(const[sx0,sx1]of domainSpans(domainBefore,y,b.x0,b.x1))for(let x=sx0;x<sx1;x++){
        if(!pointInRoi(x,y,roi))continue;
        const dst=(y*im.width+x)*4,src=((y-b.y0)*crop.width+(x-b.x0))*4;
        im.data[dst]=processed.data[src];im.data[dst+1]=processed.data[src+1];im.data[dst+2]=processed.data[src+2];im.data[dst+3]=processed.data[src+3];
      }
    }
    domain=domainBefore?regionIntersection(domainBefore,union):union;
    im.domain=domain;im.channels=channels;
  }
  im.domain=domain;im.channels=channels;
  return im;
}
export function pointInRoi(x:number,y:number,roi:Roi):boolean{
  let inside=false;
  if(roi.shape==='region'){inside=roi.region?regionContains(roi.region,Math.floor(x),Math.floor(y)):false}
  else if(roi.shape==='rect'){inside=x>=roi.x&&x<roi.x+roi.width&&y>=roi.y&&y<roi.y+roi.height}
  else if(roi.shape==='rotated-rect'){const cx=roi.x+roi.width/2,cy=roi.y+roi.height/2;const rad=-(roi.angle??0)*Math.PI/180;const dx=x-cx,dy=y-cy;const lx=dx*Math.cos(rad)-dy*Math.sin(rad),ly=dx*Math.sin(rad)+dy*Math.cos(rad);inside=Math.abs(lx)<=roi.width/2&&Math.abs(ly)<=roi.height/2}
  else if(roi.shape==='circle'||roi.shape==='annulus'){const cx=roi.x+roi.width/2,cy=roi.y+roi.height/2;const d=Math.hypot((x-cx)/(roi.width/2),(y-cy)/(roi.height/2));inside=d<=1&&(roi.shape!=='annulus'||d>=(roi.innerRadius??0.5))}
  else if(roi.shape==='polygon'||roi.shape==='free'){const pts=roi.points??[];if(pts.length>=3){let c=false;for(let i=0,j=pts.length-1;i<pts.length;j=i++){const xi=pts[i].x,yi=pts[i].y,xj=pts[j].x,yj=pts[j].y;if(((yi>y)!==(yj>y))&&(x<(xj-xi)*(y-yi)/(yj-yi)+xi))c=!c}inside=c}}
  else if(roi.shape==='line'||roi.shape==='polyline'){const pts=roi.points??[];const half=(roi.lineWidth??3)/2;for(let i=0;i+1<pts.length;i++){const a=pts[i],b=pts[i+1];const vx=b.x-a.x,vy=b.y-a.y;const len2=vx*vx+vy*vy||1;const t=Math.max(0,Math.min(1,((x-a.x)*vx+(y-a.y)*vy)/len2));const d=Math.hypot(x-(a.x+t*vx),y-(a.y+t*vy));if(d<=half){inside=true;break}}}
  return roi.maskMode==='outside'?!inside:inside;
}
export function roiBounds(im:{width:number;height:number},roi?:Roi){
  if(!roi||roi.maskMode==='outside')return{x0:0,y0:0,x1:im.width,y1:im.height};
  // Line / polyline: bound by the points themselves plus half the line
  // width (x/y/width/height are only the editor's bounding box and may
  // be stale or zero on one axis for a straight vertical/horizontal line).
  if((roi.shape==='line'||roi.shape==='polyline')&&roi.points?.length){
    const half=(roi.lineWidth??8)/2+1;
    const xs=roi.points.map(p=>p.x),ys=roi.points.map(p=>p.y);
    return{x0:Math.max(0,Math.floor(Math.min(...xs)-half)),y0:Math.max(0,Math.floor(Math.min(...ys)-half)),x1:Math.min(im.width,Math.ceil(Math.max(...xs)+half)),y1:Math.min(im.height,Math.ceil(Math.max(...ys)+half))};
  }
  const expand=roi.shape==='rotated-rect'?Math.hypot(roi.width,roi.height)/2:0;
  // Circle/annulus mask inclusion is d<=1 on integer pixel coordinates
  // (pointInRoi), so the rightmost included pixel is
  // floor(roi.x+roi.width) and the bottom one floor(roi.y+roi.height).
  // roiBounds is exclusive on the right/bottom (x<x1, y<y1 scans and
  // crops), so x1/y1 must be one past those pixels. ceil() equals
  // floor() when roi.x+roi.width is an integer and dropped that
  // boundary pixel; floor()+1 is exact in both cases.
  if(roi.shape==='circle'||roi.shape==='annulus'){
    return{x0:Math.max(0,Math.floor(roi.x)),y0:Math.max(0,Math.floor(roi.y)),x1:Math.min(im.width,Math.floor(roi.x+roi.width)+1),y1:Math.min(im.height,Math.floor(roi.y+roi.height)+1)};
  }
  return{x0:Math.max(0,Math.floor(roi.x-expand)),y0:Math.max(0,Math.floor(roi.y-expand)),x1:Math.min(im.width,Math.ceil(roi.x+roi.width+expand)),y1:Math.min(im.height,Math.ceil(roi.y+roi.height+expand))}}
export function roiPixels(im:RasterImage,roi?:Roi){const pts:{x:number;y:number}[]=[];if(!roi){for(let y=0;y<im.height;y++)for(let x=0;x<im.width;x++)pts.push({x,y});return pts}
  const b=roiBounds(im,roi);
  for(let y=b.y0;y<b.y1;y++)for(let x=b.x0;x<b.x1;x++)if(pointInRoi(x,y,roi))pts.push({x,y});
  return pts}
/** Basic measurement over domain ∩ ROI only: count is the number of
 * valid pixels, and mean/min/max never see domain-outside pixels.
 * On a 1-channel image meanR/meanG/meanB equal mean (R=G=B truth). */
export function measureBasic(im:RasterImage,roi?:Roi){const b=roiBounds(im,roi);let sum=0,r=0,g=0,bl=0,min=255,max=0,n=0;for(let y=b.y0;y<b.y1;y++)for(const[sx0,sx1]of domainSpans(im.domain,y,b.x0,b.x1))for(let x=sx0;x<sx1;x++){if(roi&&!pointInRoi(x,y,roi))continue;const i=(y*im.width+x)*4;const v=(im.data[i]+im.data[i+1]+im.data[i+2])/3;sum+=v;if(v<min)min=v;if(v>max)max=v;r+=im.data[i];g+=im.data[i+1];bl+=im.data[i+2];n++}const d=Math.max(1,n);const mean=sum/d;const mono=im.channels===1;return{count:n,mean,min:n?min:0,max,meanR:mono?mean:r/d,meanG:mono?mean:g/d,meanB:mono?mean:bl/d}}
export interface ExtractedRegion { region:RunLengthRegion; area:number; perimeter:number; centroidX:number; centroidY:number; x:number; y:number; width:number; height:number; circularity:number; aspectRatio:number; angle:number; holes:number; meanGray:number }
/** Threshold extraction shared by area / blob (simulation path; native path
 * thresholds in OpenCV and run-length encodes the binary mask the same
 * way). Foreground: invert=true -> gray <= threshold (dark), else
 * gray > threshold. Components are run-length regions labeled by the
 * run-length labeling core (connectivity 4 or 8, default 8), filtered by area,
 * sorted by area descending. */
function extractInternal(im:RasterImage,opts:{threshold?:number;invert?:boolean;minArea?:number;maxArea?:number;connectivity?:4|8}={},roi?:Roi):{list:ExtractedRegion[];union:RunLengthRegion}{
  const threshold=opts.threshold??128; const invert=opts.invert!==false;
  const minArea=Math.max(1,opts.minArea??1); const maxArea=opts.maxArea??0;
  const b=roiBounds(im,roi);
  // Accumulate each foreground run's gray sum during the threshold scan
  // itself, aligned with the run index, so meanGray later is O(runs),
  // not a second foreground-pixel loop. Runs come out sorted and
  // maximal per row, so regionFromSortedRuns needs no re-sort.
  const triples:number[]=[]; const runSums:number[]=[];
  // Foreground is masked by the domain: domain-outside pixels do not
  // exist for extraction, so they neither form nor join components.
  for(let y=b.y0;y<b.y1;y++)for(const[sx0,sx1]of domainSpans(im.domain,y,b.x0,b.x1)){let x0=-1;let segSum=0;
    for(let x=sx0;x<=sx1;x++){
      const g=x<sx1?grayAt(im,x,y):0;
      const fg=x<sx1&&(!roi||pointInRoi(x,y,roi))&&(invert?g<=threshold:g>threshold);
      if(fg){if(x0<0){x0=x;segSum=0}segSum+=g}
      else if(x0>=0){triples.push(y,x0,x);runSums.push(segSum);x0=-1}
    }}
  const whole=regionFromSortedRuns(im.width,im.height,Int32Array.from(triples));
  const labeled=labelRegionRuns(whole,opts.connectivity??8);
  const graySums=new Float64Array(labeled.count);
  for(let i=0;i<labeled.labels.length;i++)graySums[labeled.labels[i]]+=runSums[i];
  const keep=labeled.stats.map(st=>st.area>=minArea&&!(maxArea>0&&st.area>maxArea));
  const regions=materializeComponents(whole,labeled,keep);
  const out:ExtractedRegion[]=[]; let ri=0;
  for(let c=0;c<labeled.count;c++){
    if(!keep[c])continue;
    const region=regions[ri++]; const st=labeled.stats[c]; const m=labeled.moments[c];
    const perimeter=regionPerimeter(region);
    out.push({region,area:st.area,perimeter,centroidX:st.centroidX,centroidY:st.centroidY,x:st.x,y:st.y,width:st.width,height:st.height,circularity:perimeter?4*Math.PI*st.area/(perimeter*perimeter):0,aspectRatio:st.width/Math.max(1,st.height),angle:(0.5*Math.atan2(2*m.mu11,m.mu20-m.mu02)*180)/Math.PI,holes:regionHoles(region),meanGray:st.area?graySums[c]/st.area:0});
  }
  out.sort((a,c)=>c.area-a.area);
  return{list:out,union:filterRegionRuns(whole,labeled,keep)};
}
export function extractRegions(im:RasterImage,opts:{threshold?:number;invert?:boolean;minArea?:number;maxArea?:number;connectivity?:4|8}={},roi?:Roi):ExtractedRegion[]{
  return extractInternal(im,opts,roi).list;
}
/** Area extraction: all extracted components unioned into ONE region
 * (disconnected parts stay one region, single-region union state), even when
 * empty. Components below minArea are dropped before the union. */
export function extractAreaRegion(im:RasterImage,opts:{threshold?:number;invert?:boolean;minArea?:number;connectivity?:4|8}={},roi?:Roi):{region:RunLengthRegion;components:ExtractedRegion[]}{
  const {list,union}=extractInternal(im,{...opts,minArea:opts.minArea??1},roi);
  return{region:union,components:list};
}
export function blobs(im:RasterImage,threshold=128,roi?:Roi){return extractRegions(im,{threshold,invert:true,minArea:3},roi).map(({region,...rest})=>rest)}
/** Profile over domain ∩ ROI. Only rect / rotated-rect / line /
 * polyline ROIs have a projection axis (see profile.ts); anything
 * else is a reasoned error. A rect projects onto its width
 * (direction 'x') or height ('y') axis; a rotated-rect always
 * projects onto its width axis (the angle direction, direction is
 * ignored). pos is in local coordinates
 * (origin at the rectangle's top-left corner); lines sample along
 * their length with pos = cumulative distance from the first point.
 * Each position averages valid (domain ∩ ROI) pixels only; a position
 * with no valid pixel produces no point. */
export function profile(im:RasterImage,roi?:Roi,direction:'x'|'y'='x',smoothingWidth=1){
  const shapeError=profileRoiError(roi);
  if(shapeError)throw new Error(shapeError);
  const b=roiBounds(im,roi);
  const sums=new Map<number,number>(),counts=new Map<number,number>();
  const add=(pos:number,value:number)=>{sums.set(pos,(sums.get(pos)??0)+value);counts.set(pos,(counts.get(pos)??0)+1)};
  if(roi&&(roi.shape==='line'||roi.shape==='polyline')){
    const pts=roi.points??[];const lengths=polylineLengths(pts);const half=(roi.lineWidth??8)/2;
    for(let y=b.y0;y<b.y1;y++)for(const[sx0,sx1]of domainSpans(im.domain,y,b.x0,b.x1))for(let x=sx0;x<sx1;x++){
      // Closest segment wins, so joint areas are counted once.
      let bestDist=Infinity,bestS=0;
      for(let i=1;i<pts.length;i++){
        const a=pts[i-1],c=pts[i];const vx=c.x-a.x,vy=c.y-a.y;const len2=vx*vx+vy*vy||1;
        const t=Math.max(0,Math.min(1,((x-a.x)*vx+(y-a.y)*vy)/len2));
        const d=Math.hypot(x-(a.x+t*vx),y-(a.y+t*vy));
        if(d<bestDist){bestDist=d;bestS=lengths[i-1]+t*(lengths[i]-lengths[i-1])}
      }
      if(bestDist<=half)add(Math.floor(bestS),grayAt(im,x,y));
    }
  }else{
    const rect=roi??{x:0,y:0,width:im.width,height:im.height,angle:0};
    const angle=roi?.shape==='rotated-rect'?(roi.angle??0):0;
    const rad=angle*Math.PI/180,cos=Math.cos(rad),sin=Math.sin(rad);
    const cx=rect.x+rect.width/2,cy=rect.y+rect.height/2;
    for(let y=b.y0;y<b.y1;y++)for(const[sx0,sx1]of domainSpans(im.domain,y,b.x0,b.x1))for(let x=sx0;x<sx1;x++){
      const dx=x-cx,dy=y-cy;
      const u=dx*cos+dy*sin+rect.width/2;
      const v=-dx*sin+dy*cos+rect.height/2;
      if(u<0||u>=rect.width||v<0||v>=rect.height)continue;
      add(Math.floor(roi?.shape==='rect'&&direction==='y'?v:u),grayAt(im,x,y));
    }
  }
  const raw:ProfilePoint[]=[...sums.keys()].sort((a,c)=>a-c).map(pos=>({pos,value:sums.get(pos)!/counts.get(pos)!}));
  if(!raw.length)throw new Error(`計測ROI「${roi?.name??''}」とドメイン（前処理ROI）の交差が空です`);
  const summary=summarizeProfile(raw,smoothingWidth);
  return{...summary,peak:{pos:summary.points.find(p=>p.value===summary.peak)?.pos??0,value:summary.peak},valley:{pos:summary.points.find(p=>p.value===summary.valley)?.pos??0,value:summary.valley}};
}
export function ncc(im:RasterImage,template:RasterImage){let best={score:-1,x:0,y:0};const tw=Math.min(template.width,im.width),th=Math.min(template.height,im.height);for(let y=0;y<=im.height-th;y+=4)for(let x=0;x<=im.width-tw;x+=4){let a=0,b=0,c=0;for(let yy=0;yy<th;yy+=4)for(let xx=0;xx<tw;xx+=4){const u=grayAt(im,x+xx,y+yy)-128,v=grayAt(template,xx,yy)-128;a+=u*v;b+=u*u;c+=v*v}const score=a/Math.max(1,Math.sqrt(b*c));if(score>best.score)best={score,x,y}}return best}

export function downscaleRaster(im:RasterImage,maxDimension=1280):RasterImage{
  const scale=Math.min(1,maxDimension/Math.max(im.width,im.height));
  if(scale>=1)return im;
  const w=Math.max(1,Math.round(im.width*scale)),h=Math.max(1,Math.round(im.height*scale));
  const data=new Uint8ClampedArray(w*h*4);
  for(let y=0;y<h;y++){const sy=Math.min(im.height-1,Math.floor(y/scale));for(let x=0;x<w;x++){const sx=Math.min(im.width-1,Math.floor(x/scale));const i=(sy*im.width+sx)*4,o=(y*w+x)*4;data[o]=im.data[i];data[o+1]=im.data[i+1];data[o+2]=im.data[i+2];data[o+3]=im.data[i+3]}}
  return{width:w,height:h,data,channels:im.channels}; // domain dropped: scaled coordinates
}

// Geometry inspection, simulation path only (native path: opencvInspect).
// Auto-binarization rule (判断待ち): thresholdMode=auto uses Otsu;
// edgeMode=laplacian applies Laplacian -> abs -> Otsu instead of gray.
// Foreground polarity is explicit (dark/light), never guessed.
import { boundingRect, inscribedCircleFromDistance, inscribedRect, inscribedRotatedRect, minAreaRect, minEnclosingCircle, type Pt } from './geometry';
export function otsuThreshold(values: number[]): number {
  const hist = new Array(256).fill(0);
  for (const v of values) hist[Math.max(0, Math.min(255, Math.round(v)))]++;
  const total = values.length || 1;
  let sum = 0; for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0, wB = 0, best = -1, threshold = 128;
  for (let i = 0; i < 256; i++) {
    wB += hist[i]; if (!wB) continue;
    const wF = total - wB; if (!wF) break;
    sumB += i * hist[i];
    const between = wB * wF * (sumB / wB - (sum - sumB) / wF) ** 2;
    if (between > best) { best = between; threshold = i; }
  }
  return threshold;
}
export function geometryFromComponents(
  components: {
    points: Pt[];
    area: number;
    dist?: { data: ArrayLike<number>; width: number; height: number; offsetX: number; offsetY: number };
    inscribedCircle?: { centerX: number; centerY: number; radius: number; area: number };
  }[],
  shape: string, namePrefix: string,
): Record<string, unknown> {
  const geoms = components.map((c) => {
    if (shape === 'bounding-rect') return { ...boundingRect(c.points), radius: 0 };
    if (shape === 'min-area-rect') return { ...minAreaRect(c.points), radius: 0 };
    if (shape === 'enclosing-circle') { const g = minEnclosingCircle(c.points); return { x: g.centerX - g.radius, y: g.centerY - g.radius, width: g.radius * 2, height: g.radius * 2, centerX: g.centerX, centerY: g.centerY, angle: 0, area: g.area, radius: g.radius }; }
    if (shape === 'inscribed-rect') return { ...inscribedRect(c.points), radius: 0 };
    if (shape === 'inscribed-rotated-rect') return { ...inscribedRotatedRect(c.points), radius: 0 };
    // inscribed-circle
    if (c.inscribedCircle) { const g = c.inscribedCircle; return { x: g.centerX - g.radius, y: g.centerY - g.radius, width: g.radius * 2, height: g.radius * 2, centerX: g.centerX, centerY: g.centerY, angle: 0, area: g.area, radius: g.radius }; }
    if (c.dist) { const g = inscribedCircleFromDistance(c.dist.data, c.dist.width, c.dist.height, c.dist.offsetX, c.dist.offsetY); return { x: g.centerX - g.radius, y: g.centerY - g.radius, width: g.radius * 2, height: g.radius * 2, centerX: g.centerX, centerY: g.centerY, angle: 0, area: g.area, radius: g.radius }; }
    const r = inscribedRect(c.points); const radius = Math.min(r.width, r.height) / 2;
    return { x: r.centerX - radius, y: r.centerY - radius, width: radius * 2, height: radius * 2, centerX: r.centerX, centerY: r.centerY, angle: 0, area: Math.PI * radius * radius, radius };
  });
  const rois = geoms.map((g, i) => ({
    id: `${namePrefix}-roi-${i}`, name: `${namePrefix}ROI${String(i + 1).padStart(3, '0')}`,
    shape: shape.includes('circle') ? 'circle' : shape.includes('rotated') || shape === 'min-area-rect' ? 'rotated-rect' : 'rect',
    x: g.x, y: g.y, width: Math.max(1, g.width), height: Math.max(1, g.height), angle: g.angle, maskMode: 'inside',
  }));
  const first = geoms[0];
  return {
    count: geoms.length,
    x: first?.x ?? 0, y: first?.y ?? 0, width: first?.width ?? 0, height: first?.height ?? 0,
    centerX: first?.centerX ?? 0, centerY: first?.centerY ?? 0, angle: first?.angle ?? 0,
    radius: first?.radius ?? 0, area: first?.area ?? 0,
    widths: geoms.map((g) => g.width), heights: geoms.map((g) => g.height),
    areas: geoms.map((g) => g.area), radii: geoms.map((g) => g.radius),
    centerXs: geoms.map((g) => g.centerX), centerYs: geoms.map((g) => g.centerY),
    angles: geoms.map((g) => g.angle),
    rois,
  };
}
export function geometrySim(unit: { params?: Record<string, unknown>; name: string }, im: RasterImage, roi?: Roi): Record<string, any> {
  const p = unit.params ?? {};
  const shape = String(p.shape ?? 'bounding-rect');
  const b = roiBounds(im, roi);
  const gray = new Float64Array(im.width * im.height);
  // Masked field: outside domain ∩ ROI is blank (0), so the Laplacian
  // at a valid pixel never reads invalid raw neighbours (native path
  // zeroes outside the mask the same way).
  for (let y = b.y0; y < b.y1; y++) for (const [sx0, sx1] of domainSpans(im.domain, y, b.x0, b.x1)) for (let x = sx0; x < sx1; x++) {
    if (roi && !pointInRoi(x, y, roi)) continue;
    gray[y * im.width + x] = grayAt(im, x, y);
  }
  let field = gray;
  if (String(p.edgeMode ?? 'none') === 'laplacian') {
    field = new Float64Array(im.width * im.height);
    for (let y = 1; y < im.height - 1; y++) for (let x = 1; x < im.width - 1; x++) {
      const i = y * im.width + x;
      field[i] = Math.min(255, Math.abs(gray[i - im.width] + gray[i + im.width] + gray[i - 1] + gray[i + 1] - 4 * gray[i]));
    }
  }
  // Binarization is masked by the domain, and the auto threshold
  // histogram sees domain ∩ ROI pixels only.
  const values: number[] = [];
  for (let y = b.y0; y < b.y1; y++) for (const [sx0, sx1] of domainSpans(im.domain, y, b.x0, b.x1)) for (let x = sx0; x < sx1; x++) if (!roi || pointInRoi(x, y, roi)) values.push(field[y * im.width + x]);
  const threshold = String(p.thresholdMode ?? 'auto') === 'fixed' ? Number(p.threshold ?? 128) : otsuThreshold(values);
  const dark = String(p.foreground ?? 'dark') !== 'light';
  const fg = new Uint8Array(im.width * im.height);
  for (let y = b.y0; y < b.y1; y++) for (const [sx0, sx1] of domainSpans(im.domain, y, b.x0, b.x1)) for (let x = sx0; x < sx1; x++) {
    if (roi && !pointInRoi(x, y, roi)) continue;
    const v = field[y * im.width + x];
    if (dark ? v <= threshold : v > threshold) fg[y * im.width + x] = 1;
  }
  const minArea = Math.max(1, Number(p.minArea ?? 10));
  const seen = new Uint8Array(im.width * im.height);
  const components: { points: Pt[]; area: number; dist?: any }[] = [];
  for (let start = 0; start < fg.length; start++) {
    if (!fg[start] || seen[start]) continue;
    const q = [start]; seen[start] = 1; const pts: number[] = [];
    while (q.length) {
      const cur = q.pop()!; pts.push(cur);
      const x = cur % im.width; const y = Math.floor(cur / im.width);
      for (const [xx, yy] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
        if (xx < 0 || yy < 0 || xx >= im.width || yy >= im.height) continue;
        const id = yy * im.width + xx;
        if (!seen[id] && fg[id]) { seen[id] = 1; q.push(id); }
      }
    }
    if (pts.length < minArea) continue;
    const inComp = new Set(pts);
    const boundary: Pt[] = [];
    for (const id of pts) {
      const x = id % im.width; const y = Math.floor(id / im.width);
      if (!inComp.has(id - 1) || !inComp.has(id + 1) || !inComp.has(id - im.width) || !inComp.has(id + im.width)) boundary.push({ x, y });
    }
    let dist: any;
    if (shape === 'inscribed-circle') {
      // BFS distance to background (simulation only).
      const d = new Float64Array(im.width * im.height).fill(-1);
      const queue: number[] = [];
      for (const id of pts) {
        const x = id % im.width; const y = Math.floor(id / im.width);
        if (!inComp.has(id - 1) || !inComp.has(id + 1) || !inComp.has(id - im.width) || !inComp.has(id + im.width)) { d[id] = 1; queue.push(id); }
      }
      for (let qi = 0; qi < queue.length; qi++) {
        const cur = queue[qi]; const x = cur % im.width; const y = Math.floor(cur / im.width);
        for (const [xx, yy] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
          const id = yy * im.width + xx;
          if (inComp.has(id) && d[id] < 0) { d[id] = d[cur] + 1; queue.push(id); }
        }
      }
      dist = { data: d, width: im.width, height: im.height, offsetX: 0, offsetY: 0 };
    }
    components.push({ points: boundary.length ? boundary : pts.map((id) => ({ x: id % im.width, y: Math.floor(id / im.width) })), area: pts.length, dist });
  }
  components.sort((a, c) => c.area - a.area);
  const selected = String(p.target ?? 'largest') === 'all' ? components : components.slice(0, 1);
  return geometryFromComponents(selected, shape, unit.name) as Record<string, any>;
}

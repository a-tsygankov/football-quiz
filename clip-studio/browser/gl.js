// WebGL2 frame pipeline: caption fill, crop, filters, masks, transitions and area resize.
// Textures keep image row 0 at texel row 0 (top first); only the final pass to the canvas flips.

const VS = `#version 300 es
void main(){vec2 p=vec2(float((gl_VertexID<<1)&2),float(gl_VertexID&2));gl_Position=vec4(p*2.0-1.0,0.0,1.0);}`;
const HEAD = `#version 300 es
precision highp float;precision highp int;out vec4 o;
int refl(int i,int n){if(n<=1)return 0;if(i<0)i=-i;if(i>=n)i=2*n-2-i;return clamp(i,0,n-1);}
float luma(vec3 c){vec3 q=floor(c*255.0+0.5);return floor(dot(q,vec3(0.299,0.587,0.114))+0.5);}
vec3 hsv(vec3 c){vec3 q=floor(c*255.0+0.5);float v=max(q.r,max(q.g,q.b)),m=min(q.r,min(q.g,q.b)),d=v-m;
float s=v>0.0?floor(255.0*d/v+0.5):0.0;float h=0.0;
if(d>0.0){if(v==q.r)h=60.0*(q.g-q.b)/d;else if(v==q.g)h=120.0+60.0*(q.b-q.r)/d;else h=240.0+60.0*(q.r-q.g)/d;if(h<0.0)h+=360.0;}
return vec3(floor(h/2.0+0.5),s,v);}
`;
const AREA_FN = `
uniform sampler2D u_src;uniform vec2 u_srcSize;
vec4 area(vec2 p,vec2 origin,vec2 scale){ivec2 n=ivec2(clamp(ceil(scale-1e-4),vec2(1.0),vec2(8.0)));vec4 s=vec4(0.0);
for(int y=0;y<8;y++){if(y>=n.y)break;for(int x=0;x<8;x++){if(x>=n.x)break;
vec2 pos=(origin+p-0.5+(vec2(float(x),float(y))+0.5)/vec2(n))*scale;s+=texture(u_src,pos/u_srcSize);}}
return s/float(n.x*n.y);}
`;
const SHADERS = {
  // Resample a source rectangle to the target; mode 1 writes OpenCV gray and saturation.
  area: AREA_FN + `uniform vec4 u_rect;uniform vec2 u_dst;uniform int u_flip;uniform int u_mode;
void main(){vec2 p=gl_FragCoord.xy;if(u_flip==1)p.y=u_dst.y-p.y;vec2 scale=u_rect.zw/u_dst;
vec4 c=area(p,u_rect.xy/scale,scale);
if(u_mode==1){vec3 h=hsv(c.rgb);o=vec4(luma(c.rgb)/255.0,h.y/255.0,0.0,1.0);}else o=vec4(c.rgb,1.0);}`,
  crop: `uniform sampler2D u_src;uniform vec4 u_crop;uniform int u_mode;
void main(){ivec2 p=ivec2(gl_FragCoord.xy);vec3 c=texelFetch(u_src,ivec2(u_crop.xy)+p,0).rgb;
o=vec4(u_mode==1?vec3(luma(c)/255.0):c,1.0);}`,
  hblurLuma: `uniform sampler2D u_src;uniform vec4 u_crop;uniform int u_radius;uniform float u_w[65];
void main(){ivec2 p=ivec2(gl_FragCoord.xy);int W=int(u_crop.z);float s=0.0;
for(int k=-32;k<=32;k++){if(k<-u_radius||k>u_radius)continue;int x=refl(p.x+k,W);
s+=u_w[k+32]*luma(texelFetch(u_src,ivec2(int(u_crop.x)+x,int(u_crop.y)+p.y),0).rgb);}
o=vec4(s/255.0,0.0,0.0,1.0);}`,
  vblurLut: `uniform sampler2D u_src;uniform sampler2D u_lut;uniform int u_radius;uniform float u_w[65];uniform vec2 u_size;
void main(){ivec2 p=ivec2(gl_FragCoord.xy);int H=int(u_size.y);float s=0.0;
for(int k=-32;k<=32;k++){if(k<-u_radius||k>u_radius)continue;s+=u_w[k+32]*texelFetch(u_src,ivec2(p.x,refl(p.y+k,H)),0).r*255.0;}
int i=int(clamp(floor(s+0.5),0.0,255.0));o=vec4(texelFetch(u_lut,ivec2(i,0),0).rgb,1.0);}`,
  neutralMask: `uniform sampler2D u_src;uniform vec4 u_crop;
void main(){vec3 h=hsv(texelFetch(u_src,ivec2(u_crop.xy)+ivec2(gl_FragCoord.xy),0).rgb);
o=vec4((h.y>65.0&&h.z>45.0&&(h.x<35.0||h.x>85.0))?1.0:0.0,0.0,0.0,1.0);}`,
  morph: `uniform sampler2D u_src;uniform vec2 u_size;uniform int u_op;
void main(){ivec2 p=ivec2(gl_FragCoord.xy);float r=u_op==0?1.0:0.0;
for(int y=-1;y<=1;y++)for(int x=-1;x<=1;x++){ivec2 q=p+ivec2(x,y);if(q.x<0||q.y<0||q.x>=int(u_size.x)||q.y>=int(u_size.y))continue;
float v=texelFetch(u_src,q,0).r;r=u_op==0?min(r,v):max(r,v);}o=vec4(r,0.0,0.0,1.0);}`,
  neutralCompose: `uniform sampler2D u_src;uniform sampler2D u_mask;uniform vec4 u_crop;
void main(){ivec2 p=ivec2(gl_FragCoord.xy);int W=int(u_crop.z),H=int(u_crop.w);float k[5]=float[5](1.0,4.0,6.0,4.0,1.0);float m=0.0;
for(int y=-2;y<=2;y++)for(int x=-2;x<=2;x++)m+=k[x+2]*k[y+2]*texelFetch(u_mask,ivec2(refl(p.x+x,W),refl(p.y+y,H)),0).r*255.0;
m=floor(m/256.0+0.5)/255.0;vec3 c=floor(texelFetch(u_src,ivec2(u_crop.xy)+p,0).rgb*255.0+0.5);float g=luma(c/255.0);
o=vec4(floor(c*(1.0-m)+g*m)/255.0,1.0);}`,
  blend: `uniform sampler2D u_a;uniform sampler2D u_b;uniform int u_kind;uniform float u_t;uniform float u_w;
void main(){ivec2 p=ivec2(gl_FragCoord.xy);vec3 a=floor(texelFetch(u_a,p,0).rgb*255.0+0.5),b=floor(texelFetch(u_b,p,0).rgb*255.0+0.5);vec3 c;
if(u_kind==0)c=floor(a*(1.0-u_t)+b*u_t+0.5);else if(u_kind==1)c=min(floor((u_t<0.5?a:b)*abs(1.0-2.0*u_t)+0.5),255.0);
else c=float(p.x)<floor(u_w*u_t+0.5)?b:a;o=vec4(c/255.0,1.0);}`,
  capPrep: AREA_FN + `uniform sampler2D u_mask;uniform vec2 u_origin;uniform vec2 u_scale;
void main(){vec2 p=gl_FragCoord.xy;vec2 m=texelFetch(u_mask,ivec2(p),0).rg;float keep=(m.g>0.5&&m.r<0.5)?1.0:0.0;
o=vec4(area(p,u_origin,u_scale).rgb*keep,keep);}`,
  gauss: `uniform sampler2D u_src;uniform vec2 u_size;uniform ivec2 u_dir;uniform int u_radius;uniform float u_w[65];
void main(){ivec2 p=ivec2(gl_FragCoord.xy);vec4 s=vec4(0.0);
for(int k=-32;k<=32;k++){if(k<-u_radius||k>u_radius)continue;ivec2 q=p+u_dir*k;q=ivec2(refl(q.x,int(u_size.x)),refl(q.y,int(u_size.y)));s+=u_w[k+32]*texelFetch(u_src,q,0);}o=s;}`,
  capComposite: `uniform sampler2D u_src;uniform sampler2D u_mask;uniform sampler2D u_fill;uniform vec2 u_origin;uniform vec2 u_scale;uniform vec2 u_region;uniform int u_levels;
void main(){ivec2 p=ivec2(gl_FragCoord.xy);vec4 c=texelFetch(u_src,p,0);vec2 l=gl_FragCoord.xy/u_scale-u_origin;
if(l.x<0.0||l.y<0.0||l.x>=u_region.x||l.y>=u_region.y||texelFetch(u_mask,ivec2(l),0).r<0.5){o=c;return;}
vec2 uv=l/u_region;vec3 col=vec3(0.5);
for(int L=15;L>=0;L--){if(L>=u_levels)continue;vec4 t=textureLod(u_fill,uv,float(L));vec3 own=t.rgb/max(t.a,1e-6);
if(L==u_levels-1)col=t.a>1e-6?own:vec3(0.5);else col=mix(col,own,clamp(t.a*2.0,0.0,1.0));}
o=vec4(clamp(col,0.0,1.0),1.0);}`,
};

/** Normalised Gaussian weights for a 65-tap uniform, OpenCV kernel size rules. */
export function gaussianWeights(sigma, tapsPerSigma = 3) {
  const weights = new Float32Array(65);
  if (!(sigma > 0)) { weights[32] = 1; return { weights, radius: 0 }; }
  const size = Math.round(sigma * tapsPerSigma * 2 + 1) | 1;
  const radius = Math.min(32, size >> 1);
  let sum = 0;
  for (let k = -radius; k <= radius; k++) sum += (weights[k + 32] = Math.exp(-(k * k) / (2 * sigma * sigma)));
  for (let k = -radius; k <= radius; k++) weights[k + 32] /= sum;
  return { weights, radius };
}

/**
 * Mask rectangles (percent of the source frame, source seconds) as boxes in a crop of the frame:
 * [x0, y0, x1, y1, firstFrame, endFrame]. Follows the service's mask_plan and mask_boxes.
 */
export function maskBoxes(masks, fps, count, [x, y, cw, ch], w, h) {
  if (masks == null) return [];
  if (!Array.isArray(masks) || masks.length > 200) throw Error('A clip can have up to 200 masks. Remove some under Masks.');
  const boxes = [];
  for (const m of masks) {
    const v = ['x', 'y', 'w', 'h', 'start', 'end'].map((k) => Number(m?.[k]));
    const [mx, my, mw, mh, start, end] = v;
    if (!v.every(Number.isFinite) || !(mx >= 0 && mx <= 100 && my >= 0 && my <= 100 && mw > 0 && mw <= 100 && mh > 0 && mh <= 100 && start >= 0 && start < end)) throw Error('A mask has times or a size that cannot be used. Under Masks, set To later than From, or remove the mask and draw it again.');
    const lo = Math.max(0, Math.round(start * fps)), hi = Math.min(count, Math.round(end * fps));
    const x0 = Math.max(0, Math.round((w * mx) / 100) - x), y0 = Math.max(0, Math.round((h * my) / 100) - y);
    const x1 = Math.min(cw, Math.round((w * (mx + mw)) / 100) - x), y1 = Math.min(ch, Math.round((h * (my + mh)) / 100) - y);
    if (x1 > x0 && y1 > y0 && hi > lo) boxes.push([x0, y0, x1, y1, lo, hi]);
  }
  return boxes;
}

export class Renderer {
  constructor(width, height) {
    this.canvas = new OffscreenCanvas(width, height);
    const gl = this.canvas.getContext('webgl2', { premultipliedAlpha: false, preserveDrawingBuffer: true, antialias: false, alpha: false });
    if (!gl) throw Error('This browser has no WebGL2. Turn on hardware acceleration in its settings, or use a current Chrome, Edge or Safari.');
    this.gl = gl;
    this.float = !!gl.getExtension('EXT_color_buffer_float');
    gl.getExtension('OES_texture_float_linear');
    this.vao = gl.createVertexArray();
    this.programs = {};
    for (const [name, source] of Object.entries(SHADERS)) this.programs[name] = this.program(source);
    this.uploadMode = null;
    this.textures = new Set();
    this.scratch = new Map();
  }

  program(fragment) {
    const gl = this.gl, p = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, VS], [gl.FRAGMENT_SHADER, HEAD + fragment]]) {
      const s = gl.createShader(type);
      gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw Error('Shader failed: ' + gl.getShaderInfoLog(s));
      gl.attachShader(p, s);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw Error('Shader link failed: ' + gl.getProgramInfoLog(p));
    const uniforms = {};
    for (let i = 0, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i < n; i++) {
      const info = gl.getActiveUniform(p, i), name = info.name.replace(/\[0\]$/, '');
      uniforms[name] = { loc: gl.getUniformLocation(p, info.name), type: info.type };
    }
    return { p, uniforms };
  }

  /** A render target texture: format 'rgba8', 'r' (one channel, float when possible) or 'rgba16f'. */
  target(w, h, format = 'rgba8', levels = 1) {
    const gl = this.gl, tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    const internal = format === 'r' ? (this.float ? gl.R16F : gl.R8) : format === 'rgba16f' && this.float ? gl.RGBA16F : gl.RGBA8;
    gl.texStorage2D(gl.TEXTURE_2D, levels, internal, w, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, levels > 1 ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const t = { tex, fbo, w, h, levels };
    this.textures.add(t);
    return t;
  }

  /** A reusable scratch target, keyed by purpose and size. */
  temp(key, w, h, format, levels = 1) {
    const k = `${key}:${w}x${h}:${format}:${levels}`;
    if (!this.scratch.has(k)) this.scratch.set(k, this.target(w, h, format, levels));
    return this.scratch.get(k);
  }

  input() {
    const gl = this.gl, tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]])
      gl.texParameteri(gl.TEXTURE_2D, k, v);
    return { tex, w: 0, h: 0 };
  }

  /** Uploads a VideoFrame (or any image source) into an input texture. */
  async upload(t, frame) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, t.tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    if (this.uploadMode !== 'bitmap') {
      try {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, frame);
        this.uploadMode = 'direct';
      } catch (e) {
        if (this.uploadMode === 'direct') throw e;
        this.uploadMode = 'bitmap';
      }
    }
    if (this.uploadMode === 'bitmap') {
      const bitmap = await createImageBitmap(frame);
      gl.bindTexture(gl.TEXTURE_2D, t.tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
      bitmap.close();
    }
    t.w = frame.displayWidth || frame.width; t.h = frame.displayHeight || frame.height;
    return t;
  }

  /** An RG8 or RGBA8 data texture (masks, lookup tables). */
  data(t, w, h, bytes, channels) {
    const gl = this.gl;
    if (!t) {
      t = { tex: gl.createTexture() };
      gl.bindTexture(gl.TEXTURE_2D, t.tex);
      for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]])
        gl.texParameteri(gl.TEXTURE_2D, k, v);
    }
    gl.bindTexture(gl.TEXTURE_2D, t.tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    const fmt = channels === 2 ? [gl.RG8, gl.RG] : [gl.RGBA8, gl.RGBA];
    gl.texImage2D(gl.TEXTURE_2D, 0, fmt[0], w, h, 0, fmt[1], gl.UNSIGNED_BYTE, bytes);
    t.w = w; t.h = h;
    return t;
  }

  run(name, target, uniforms, textures = {}) {
    const gl = this.gl, prog = this.programs[name];
    gl.useProgram(prog.p);
    gl.bindVertexArray(this.vao);
    let unit = 0;
    for (const [k, t] of Object.entries(textures)) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, t.tex);
      if (prog.uniforms[k]) gl.uniform1i(prog.uniforms[k].loc, unit);
      unit++;
    }
    for (const [k, v] of Object.entries(uniforms)) {
      const u = prog.uniforms[k];
      if (!u) continue;
      if (u.type === gl.INT || u.type === gl.BOOL) gl.uniform1i(u.loc, v);
      else if (u.type === gl.INT_VEC2) gl.uniform2iv(u.loc, v);
      else if (u.type === gl.FLOAT && v instanceof Float32Array) gl.uniform1fv(u.loc, v);
      else if (u.type === gl.FLOAT) gl.uniform1f(u.loc, v);
      else if (u.type === gl.FLOAT_VEC2) gl.uniform2fv(u.loc, v);
      else if (u.type === gl.FLOAT_VEC4) gl.uniform4fv(u.loc, v);
    }
    if (target) { gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo); gl.viewport(0, 0, target.w, target.h); }
    else { gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, this.canvas.width, this.canvas.height); }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  read(target, x = 0, y = 0, w = target.w, h = target.h) {
    const gl = this.gl, out = new Uint8Array(w * h * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
    gl.readPixels(x, y, w, h, gl.RGBA, gl.UNSIGNED_BYTE, out);
    return out;
  }

  /** Resamples a texture rectangle into a target (or the canvas, flipped, when target is null). */
  resample(src, srcW, srcH, rect, target, mode = 0) {
    const dst = target ? [target.w, target.h] : [this.canvas.width, this.canvas.height];
    this.run('area', target, { u_srcSize: [srcW, srcH], u_rect: rect, u_dst: dst, u_flip: target ? 0 : 1, u_mode: mode }, { u_src: src });
  }

  /**
   * Fills caption pixels from their surroundings (push-pull on a mip chain), at analysis scale.
   * plan: {origin:[x,y], w, h, mask: Uint8Array RG (mask, known), scale:[sx,sy], sigma}
   */
  fillCaptions(src, out, plan) {
    this.maskTex = this.data(this.maskTex, plan.w, plan.h, plan.mask, 2);
    const levels = Math.floor(Math.log2(Math.max(plan.w, plan.h))) + 1;
    const a = this.temp('capA', plan.w, plan.h, 'rgba16f');
    const b = this.temp('capB', plan.w, plan.h, 'rgba16f', levels);
    this.run('capPrep', a, { u_srcSize: [src.w, src.h], u_origin: plan.origin, u_scale: plan.scale }, { u_src: src, u_mask: this.maskTex });
    const { weights, radius } = gaussianWeights(plan.sigma, 4);
    const mid = this.temp('capC', plan.w, plan.h, 'rgba16f');
    this.run('gauss', mid, { u_size: [plan.w, plan.h], u_dir: [1, 0], u_radius: radius, u_w: weights }, { u_src: a });
    this.run('gauss', b, { u_size: [plan.w, plan.h], u_dir: [0, 1], u_radius: radius, u_w: weights }, { u_src: mid });
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, b.tex);
    gl.generateMipmap(gl.TEXTURE_2D);
    this.run('capComposite', out, { u_origin: plan.origin, u_scale: plan.scale, u_region: [plan.w, plan.h], u_levels: levels }, { u_src: src, u_mask: this.maskTex, u_fill: b });
    return out;
  }

  /** Crops and filters `src` into `out` (crop size). */
  filter(src, out, crop, filt, lut, sigma) {
    const rect = [crop.x, crop.y, crop.w, crop.h];
    if (filt === 'night') {
      const { weights, radius } = gaussianWeights(sigma);
      const h = this.temp('luma', crop.w, crop.h, 'r');
      this.run('hblurLuma', h, { u_crop: rect, u_radius: radius, u_w: weights }, { u_src: src });
      this.lutTex = this.data(this.lutTex, 256, 1, lut, 4);
      this.run('vblurLut', out, { u_radius: radius, u_w: weights, u_size: [crop.w, crop.h] }, { u_src: h, u_lut: this.lutTex });
    } else if (filt === 'neutral') {
      const m = this.temp('nm', crop.w, crop.h, 'r'), e = this.temp('ne', crop.w, crop.h, 'r'), d = this.temp('nd', crop.w, crop.h, 'r');
      this.run('neutralMask', m, { u_crop: rect }, { u_src: src });
      this.run('morph', e, { u_size: [crop.w, crop.h], u_op: 0 }, { u_src: m });
      this.run('morph', d, { u_size: [crop.w, crop.h], u_op: 1 }, { u_src: e });
      this.run('neutralCompose', out, { u_crop: rect }, { u_src: src, u_mask: d });
    } else {
      this.run('crop', out, { u_crop: rect, u_mode: filt === 'gray' ? 1 : 0 }, { u_src: src });
    }
    return out;
  }

  /** Fills each active box with its own mean colour (truncated like a uint8 cast). */
  masks(t, boxes, index) {
    const gl = this.gl;
    for (const [x0, y0, x1, y1, lo, hi] of boxes) {
      if (index < lo || index >= hi) continue;
      const px = this.read(t, x0, y0, x1 - x0, y1 - y0), n = px.length / 4;
      let r = 0, g = 0, b = 0;
      for (let i = 0; i < px.length; i += 4) { r += px[i]; g += px[i + 1]; b += px[i + 2]; }
      gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
      gl.enable(gl.SCISSOR_TEST);
      gl.scissor(x0, y0, x1 - x0, y1 - y0);
      gl.clearColor(Math.floor(r / n) / 255, Math.floor(g / n) / 255, Math.floor(b / n) / 255, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.disable(gl.SCISSOR_TEST);
    }
  }

  blend(a, b, out, kind, t) {
    this.run('blend', out, { u_kind: { dissolve: 0, 'dip-black': 1, 'wipe-left': 2 }[kind], u_t: t, u_w: a.w }, { u_a: a, u_b: b });
    return out;
  }

  destroy() {
    const gl = this.gl;
    for (const t of this.textures) { gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fbo); }
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}

'use strict';

/**
 * Guest script: per-tab volume / pan / bass / treble / mono / compressor.
 *
 * Each media element gets ONE persistent Web Audio chain the first time an effect is needed.
 * A media element can only ever be captured once, so the chain is never torn down; changes only
 * move parameters. (Tearing it down used to leave the element captured with nothing connected,
 * which silenced the page.) Cross-origin media without CORS is left on plain `el.volume`
 * because routing it through Web Audio would also silence it.
 */
const AXIS_TAB_AUDIO_GUEST_SCRIPT = String.raw`(function(){
if(window.__axisTabAudio)return;
var S={volume:1,mono:false,pan:0,bass:0,treble:0,compressor:false,targetIndex:null};
var ctx=null;
var graphs=new WeakMap();
function ac(){
  if(!ctx)ctx=new(window.AudioContext||window.webkitAudioContext)();
  if(ctx.state==='suspended'){try{ctx.resume();}catch(e){}}
  return ctx;
}
function wantsGraph(){
  return S.mono||S.volume>1.001||Math.abs(S.pan)>0.001||Math.abs(S.bass)>0.01||Math.abs(S.treble)>0.01||S.compressor;
}
function isActive(){return wantsGraph()||S.volume<0.999;}
function corsBlocked(el){
  try{
    var u=el.currentSrc||el.src||'';
    if(!u||u.indexOf('blob:')===0||u.indexOf('data:')===0)return false;
    if(new URL(u,location.href).origin===location.origin)return false;
    return !el.crossOrigin;
  }catch(e){return false;}
}
function build(el){
  var a=ac();
  var src=a.createMediaElementSource(el);
  var mono=a.createGain();
  var pan=a.createStereoPanner();
  var bass=a.createBiquadFilter();bass.type='lowshelf';bass.frequency.value=120;
  var treble=a.createBiquadFilter();treble.type='highshelf';treble.frequency.value=4200;
  var comp=a.createDynamicsCompressor();
  var gain=a.createGain();
  src.connect(mono);mono.connect(pan);pan.connect(bass);bass.connect(treble);treble.connect(comp);comp.connect(gain);gain.connect(a.destination);
  var g={src:src,mono:mono,pan:pan,bass:bass,treble:treble,comp:comp,gain:gain};
  graphs.set(el,g);
  return g;
}
function update(g){
  try{
    g.mono.channelCountMode=S.mono?'explicit':'max';
    if(S.mono)g.mono.channelCount=1;
    g.pan.pan.value=Math.max(-1,Math.min(1,S.pan));
    g.bass.gain.value=S.bass;
    g.treble.gain.value=S.treble;
    if(S.compressor){g.comp.threshold.value=-24;g.comp.knee.value=24;g.comp.ratio.value=4;}
    else{g.comp.threshold.value=0;g.comp.knee.value=0;g.comp.ratio.value=1;}
    g.gain.gain.value=S.volume;
  }catch(e){}
}
function plain(el){
  try{el.volume=Math.max(0,Math.min(1,S.volume));}catch(e){}
}
function wire(el){
  if(!el||(el.tagName!=='VIDEO'&&el.tagName!=='AUDIO'))return;
  var g=graphs.get(el);
  if(!g){
    if(!wantsGraph()||corsBlocked(el)){plain(el);return;}
    try{g=build(el);}catch(e){plain(el);return;}
    try{el.volume=1;}catch(e){}
  }
  update(g);
}
function applyAll(){
  document.querySelectorAll('video,audio').forEach(wire);
}
var mo=new MutationObserver(function(ms){
  if(!isActive())return;
  ms.forEach(function(m){
    m.addedNodes.forEach(function(n){
      if(n.nodeType!==1)return;
      if(n.tagName==='VIDEO'||n.tagName==='AUDIO')wire(n);
      else if(n.querySelectorAll)n.querySelectorAll('video,audio').forEach(wire);
    });
  });
});
try{mo.observe(document.documentElement,{childList:true,subtree:true});}catch(e){}
window.__axisTabAudio={
  configure:function(c){
    if(!c||typeof c!=='object')return false;
    if(c.volume!=null)S.volume=Math.max(0,Math.min(2,Number(c.volume)||0));
    if(c.mono!=null)S.mono=!!c.mono;
    if(c.pan!=null)S.pan=Math.max(-1,Math.min(1,Number(c.pan)||0));
    if(c.bass!=null)S.bass=Math.max(-12,Math.min(12,Number(c.bass)||0));
    if(c.treble!=null)S.treble=Math.max(-12,Math.min(12,Number(c.treble)||0));
    if(c.compressor!=null)S.compressor=!!c.compressor;
    applyAll();
    return true;
  },
  setVolume:function(v,idx){
    S.volume=Math.max(0,Math.min(1,Number(v)||0));
    if(idx!=null&&!isNaN(idx))S.targetIndex=Number(idx);
    var list=document.querySelectorAll('video,audio');
    var target=idx!=null&&!isNaN(idx)?list[Number(idx)||0]:null;
    if(target){wire(target);return true;}
    list.forEach(wire);
    return true;
  },
  setTargetIndex:function(i){S.targetIndex=i==null?null:Number(i);},
  getMediaState:function(){
    var list=document.querySelectorAll('video');
    var idx=S.targetIndex!=null&&!isNaN(S.targetIndex)?S.targetIndex:0;
    var v=list[idx];
    if(!v)return null;
    return{paused:!!v.paused,muted:!!v.muted,volume:v.volume,duration:v.duration,currentTime:v.currentTime,count:list.length};
  },
  toggleElementMute:function(idx){
    var v=document.querySelectorAll('video')[Number(idx)||0];
    if(!v)return false;
    v.muted=!v.muted;
    return v.muted;
  }
};
})();`;

function defaultTabAudioState() {
    return {
        volume: 1,
        mono: false,
        eq: 'off',
        pan: 0,
        bass: 0,
        treble: 0,
        eqBands: [0, 0, 0, 0, 0],
        compressor: false,
        gate: 0
    };
}

function normalizeTabAudioState(tab) {
    if (!tab) return;
    if (!tab.audio || typeof tab.audio !== 'object') tab.audio = defaultTabAudioState();
    const v = Number(tab.audio.volume);
    tab.audio.volume = Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 1;
    tab.audio.mono = !!tab.audio.mono;
    tab.audio.eq = 'off';
    tab.audio.pan = Math.max(-1, Math.min(1, Number(tab.audio.pan) || 0));
    tab.audio.bass = Math.max(-12, Math.min(12, Number(tab.audio.bass) || 0));
    tab.audio.treble = Math.max(-12, Math.min(12, Number(tab.audio.treble) || 0));
    tab.audio.compressor = !!tab.audio.compressor;
    tab.audio.gate = 0;
    tab.audio.eqBands = [0, 0, 0, 0, 0];
}

function audioNeedsGraph(audio) {
    if (!audio) return false;
    if (audio.mono || Number(audio.volume) > 1.001) return true;
    if (Math.abs(Number(audio.pan) || 0) > 0.001) return true;
    if (Math.abs(Number(audio.bass) || 0) > 0.01) return true;
    if (Math.abs(Number(audio.treble) || 0) > 0.01) return true;
    return !!audio.compressor;
}

const AxisTabAudio = {
    GUEST_SCRIPT: AXIS_TAB_AUDIO_GUEST_SCRIPT,
    defaultTabAudioState,
    audioNeedsGraph,

    ensureTabState(tab) {
        normalizeTabAudioState(tab);
        return tab.audio;
    },

    async injectGuest(webview) {
        if (!webview) return false;
        try {
            await webview.executeJavaScript(AXIS_TAB_AUDIO_GUEST_SCRIPT, true);
            return true;
        } catch (_) {
            return false;
        }
    },

    async applyVolume(webview, volume, targetIndex = null) {
        if (!webview) return;
        const v = Math.max(0, Math.min(1, Number(volume) || 0));
        const idx =
            targetIndex != null && Number.isFinite(Number(targetIndex)) ? Number(targetIndex) : null;
        const idxArg = idx != null ? String(idx) : 'null';
        const js = `(function(){
            if(window.__axisTabAudio&&window.__axisTabAudio.setVolume){
                return window.__axisTabAudio.setVolume(${v},${idxArg});
            }
            var list=document.querySelectorAll('video,audio');
            var target=${idxArg}!=null?list[${idxArg}]:null;
            if(target){target.volume=${v};return true;}
            list.forEach(function(el){el.volume=${v};});
            return true;
        })()`;
        try {
            await webview.executeJavaScript(js, true);
        } catch (_) {}
    },

    async applyToWebview(webview, audioState, targetIndex = null) {
        if (!webview || !audioState) return;
        const hasGuest = await webview
            .executeJavaScript('!!window.__axisTabAudio', true)
            .catch(() => false);
        /* Default settings on a page we never touched: do nothing at all. */
        if (!audioNeedsGraph(audioState) && !hasGuest) {
            if (Number(audioState.volume) < 0.999) await this.applyVolume(webview, audioState.volume, targetIndex);
            return;
        }
        const cfg = {
            volume: audioState.volume,
            mono: audioState.mono,
            pan: audioState.pan,
            bass: audioState.bass,
            treble: audioState.treble,
            compressor: audioState.compressor
        };
        const idx =
            targetIndex != null && Number.isFinite(Number(targetIndex)) ? Number(targetIndex) : null;
        try {
            await webview.executeJavaScript(
                `(function(){
                    if(!window.__axisTabAudio){
                        ${AXIS_TAB_AUDIO_GUEST_SCRIPT}
                    }
                    window.__axisTabAudio.configure(${JSON.stringify(cfg)});
                    ${idx != null ? `window.__axisTabAudio.setTargetIndex(${idx});` : ''}
                    return true;
                })()`,
                true
            );
        } catch (_) {}
    },

    formatVolumeLabel(volume) {
        const pct = Math.round(Math.max(0, Math.min(1, Number(volume) || 0)) * 100);
        return `${pct}%`;
    }
};

if (typeof window !== 'undefined') {
    window.AxisTabAudio = AxisTabAudio;
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = { AxisTabAudio, AXIS_TAB_AUDIO_GUEST_SCRIPT, defaultTabAudioState };
}

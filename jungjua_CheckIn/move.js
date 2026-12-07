// ============================================================
//  Check In, Move Along · move.js
//  p5.js로 카메라를 그리고, 티처블 머신(포즈)으로 몸짓을 알아봐요.
//  화면 흐름(홈 → 질문 → 포즈 → 전달 …)은 아래쪽 APP 부분에 있어요.
// ============================================================

// 나의 모델 url로 교체 (포즈 설정 화면에서도 바꿀 수 있어요)
// 클래스 이름을 포즈 설정 화면의 '티처블 머신 클래스 이름'과 똑같이 맞춰 주세요.
// 예: 끄덕, 도리도리, 머리에손, 팔위로, 동그라미, OK, 볼에손, 가슴에손, 손흔들기 (+ 아무것도 안 하는 'ready' 클래스)
var MODEL_URL = "https://teachablemachine.withgoogle.com/models/w2t4wjXo1/";

// ---------- Firebase 실시간 DB (두 기기 연결) ----------
var FIREBASE_CONFIG = {
  apiKey: "AIzaSyAkOXv2P3w531gceKnaD77hrdNelrJy82U",
  authDomain: "check-in-move-along.firebaseapp.com",
  databaseURL: "https://check-in-move-along-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "check-in-move-along",
  storageBucket: "check-in-move-along.firebasestorage.app",
  messagingSenderId: "26571739709",
  appId: "1:26571739709:web:cdce03df2cb54723089054",
  measurementId: "G-RRX3FCW0V7"
};
var CONFIDENCE = 0.9; // 이 확률 이상일 때만 포즈로 인정
var HOLD_FRAMES = 8;  // 이만큼 연속으로 같은 클래스여야 인정 (잠깐 튀는 오인식 무시)

let video = null;
let model = null;
let poseData = null;
let label = "ready";
let labelProb = 0;
let pg;   // 모델에 넣을 화면 (티처블머신과 같은 200×200, 좌우반전)
let cnv;  // p5 캔버스 (카메라 화면 칸 안으로 옮겨 다녀요)

// 화면 쪽(APP)에서 쓰는 카메라 도우미
var P5CAM = {
  state: "off", // off | starting | loading | ready | failed-cam | failed-model
  labels: [],
  box: null,
  map: null,
  attach(box) {
    this.box = box;
    if (cnv) box.appendChild(cnv.elt);
    // 처음이거나 실패했으면 다시 시도 (이미 카메라가 켜졌으면 모델만 다시)
    if (this.state === "off" || /failed|denied|busy/.test(this.state)) {
      if (video && this.state === "failed-model") loadTMModel(); else if (!video) startCam();
    }
  },
  // 모델 좌표(200×200) → 카메라 칸 안의 % 위치 (스티커 자리)
  toPct(pos) {
    if (!this.map || !width) return null;
    const m = this.map;
    return { x: ((m.offX + (pos.x * m.size) / 200) / width) * 100, y: ((m.offY + (pos.y * m.size) / 200) / height) * 100 };
  },
  async setModel(url) {
    if (!url) return;
    MODEL_URL = url.endsWith("/") ? url : url + "/";
    model = null;
    if (video) loadTMModel(); else startCam();
  },
};

function setState(s) {
  P5CAM.state = s;
  if (window.APP) APP.onState();
}

function setup() {
  cnv = createCanvas(320, 240);
  cnv.parent("camPark");
  pg = createGraphics(200, 200);
  pg.pixelDensity(1); // 레티나 화면에서도 실제 200×200 픽셀로
  noLoop();
}

// 카메라 칸 크기에 캔버스 맞추기
function fitCanvas() {
  const b = P5CAM.box;
  if (!b) return;
  const w = b.clientWidth || 320, h = b.clientHeight || 240;
  if (w !== width || h !== height) resizeCanvas(w, h);
}

// 스크립트를 하나 더 불러오기 (CDN이 막혔을 때 다른 주소로)
function loadScript(src) {
  return new Promise((ok, no) => { const sc = document.createElement("script"); sc.src = src; sc.onload = ok; sc.onerror = no; document.head.appendChild(sc); });
}
async function ensureLibs() {
  if (typeof window.p5 === "undefined") {
    for (const u of ["https://unpkg.com/p5@1.9.4/lib/p5.min.js", "https://cdnjs.cloudflare.com/ajax/libs/p5.js/1.9.4/p5.min.js"]) {
      try { await loadScript(u); break; } catch (e) {}
    }
    if (typeof window.p5 === "undefined") return "p5";
  }
  // p5가 늦게 들어왔으면 직접 시작 (전역 모드)
  if (typeof window.createCapture === "undefined") { new p5(); await new Promise((r) => setTimeout(r, 300)); }
  if (typeof window.tmPose === "undefined") {
    try {
      if (typeof window.tf === "undefined") await loadScript("https://unpkg.com/@tensorflow/tfjs@1.3.1/dist/tf.min.js");
      await loadScript("https://unpkg.com/@teachablemachine/pose@0.8/dist/teachablemachine-pose.min.js");
    } catch (e) {}
  }
  return null;
}
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error("timeout")), ms))]);

async function startCam() {
  setState("starting");
  const miss = await ensureLibs();
  if (miss) { setState("failed-lib"); return; }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { setState("failed-cam"); return; }
  // 허용 창이 떠 있으면 안내
  const hint = setTimeout(() => { if (P5CAM.state === "starting") setState("asking"); }, 2500);
  try {
    const s = await withTimeout(navigator.mediaDevices.getUserMedia({ video: true }), 30000);
    s.getTracks().forEach((t) => t.stop());
  } catch (e) {
    clearTimeout(hint);
    P5CAM.err = (e && e.name) || "";
    setState(P5CAM.err === "NotAllowedError" ? "denied" : P5CAM.err === "NotReadableError" ? "busy" : "failed-cam");
    return;
  }
  clearTimeout(hint);
  try {
    video = createCapture(VIDEO);
    video.hide();
    loop();
  } catch (e) {
    setState("failed-lib");
    return;
  }
  HANDLM.load();
  if (typeof window.tmPose === "undefined") { setState("failed-model"); return; }
  loadTMModel();
}

// 비동기처리 함수 안에서만 await 쓸수있음 (모델 로드 끝날 때까지 기다리게 함)
// ---------- 손 인식 (MediaPipe Hand Landmarker): 손만 보여도 손·손가락 위치를 찾아요 ----------
var HANDLM = {
  state: "off", lm: null, lastT: 0,
  async load() {
    if (this.state !== "off") return;
    this.state = "loading";
    try {
      const V = await import("https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs");
      const fs = await V.FilesetResolver.forVisionTasks("https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm");
      const opt = (d) => ({ baseOptions: { modelAssetPath: "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task", delegate: d }, runningMode: "VIDEO", numHands: 2 });
      try { this.lm = await V.HandLandmarker.createFromOptions(fs, opt("GPU")); }
      catch (e) { this.lm = await V.HandLandmarker.createFromOptions(fs, opt("CPU")); }
      this.state = "ready";
      // 티처블 머신을 못 불러와도 손 인식만으로 쓸 수 있게
      if (P5CAM.state === "failed-model") setState("ready");
      startLoop();
    } catch (e) {
      console.warn("hand landmarker", e);
      this.state = "failed";
    }
  },
  // 손가락 21개 점을 티처블 머신과 같은 200×200 좌우반전 화면 좌표로 바꿔서 돌려줘요
  detect(now) {
    if (!this.lm || !video || !video.elt || video.elt.readyState < 2) return [];
    if (now <= this.lastT) now = this.lastT + 1;
    this.lastT = now;
    let res;
    try { res = this.lm.detectForVideo(video.elt, now); } catch (e) { return []; }
    const W = video.elt.videoWidth, H = video.elt.videoHeight, S = Math.min(W, H);
    const ox = (W - S) / 2, oy = (H - S) / 2;
    return (res.landmarks || []).map((pts) => pts.map((p) => ({ x: 200 - ((p.x * W - ox) / S) * 200, y: ((p.y * H - oy) / S) * 200 })));
  }
};
var LOOPING = false;
function startLoop() { if (!LOOPING) { LOOPING = true; predictLoop(); } }

async function loadTMModel() {
  setState("loading");
  try {
    model = await tmPose.load(MODEL_URL + "model.json", MODEL_URL + "metadata.json");
    P5CAM.labels = model.getClassLabels ? model.getClassLabels() : [];
  } catch (e) {
    model = null;
    P5CAM.labels = [];
    setState(HANDLM.state === "ready" ? "ready" : "failed-model");
    return;
  }
  setState("ready");
  startLoop();
}

function draw() {
  fitCanvas();
  background(30, 32, 36);
  if (!video || !video.width) return;

  // 1. 카메라를 칸에 꽉 차게 그리기 (좌우반전)
  const k = max(width / video.width, height / video.height);
  const vw = video.width * k, vh = video.height * k;
  push();
  translate(width / 2, height / 2);
  scale(-1, 1);
  image(video, -vw / 2, -vh / 2, vw, vh);
  pop();

  // 2. 관절 그리기: 좌표는 pg(200×200) 기준 → 영상 가운데 정사각형 크기로 키우기
  const size = min(video.width, video.height) * k;
  const offX = (width - size) / 2, offY = (height - size) / 2;
  P5CAM.map = { size, offX, offY };
  if (poseData) {
    push();
    translate(offX, offY);
    scale(size / 200);
    tmPose.drawKeypoints(poseData.keypoints, 0.5, drawingContext, 3, "#B8F2F4", "#006D73");
    pop();
  }
}

async function predictLoop() {
  if (video && video.width) {
    let pose = null;
    if (model) {
      // 티처블머신이 학습한 화면과 똑같이: 가운데 정사각형 → 좌우반전 → 200×200
      const s = min(video.width, video.height);
      pg.push();
      pg.translate(200, 0);
      pg.scale(-1, 1);
      pg.image(video, 0, 0, 200, 200, (video.width - s) / 2, (video.height - s) / 2, s, s);
      pg.pop();

      const out = await model.estimatePose(pg.elt);
      pose = out.pose;
      const prediction = await model.predict(out.posenetOutput);

      // 확률이 가장 큰 라벨 선택
      let topLabel = "ready", topProb = 0;
      for (let i = 0; i < prediction.length; i++) {
        if (prediction[i].probability > topProb) {
          topProb = prediction[i].probability;
          topLabel = prediction[i].className;
        }
      }
      if (topProb < CONFIDENCE) topLabel = "ready"; // 확신이 낮으면 아무 포즈도 아닌 것으로
      label = topLabel;
      labelProb = topProb;
      poseData = pose;
    }
    const now = performance.now();
    const hands = HANDLM.detect(now);
    if (window.APP) APP.onPose(label, labelProb, poseData, now, hands);
  }
  requestAnimationFrame(predictLoop);
}

// ============================================================
//  APP: 화면 흐름과 인터랙션
// ============================================================
(function(){
'use strict';
const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
/* 헷갈리지 않게 '상대' 대신 직접 부르는 이름 */
const NAME = {grandma:'할머니', grandson:'주아'};
const INIT = {grandma:'', grandson:''};
let OWNER = 'grandma', DEMO_TIME = 'real';
const other = r => r === 'grandma' ? 'grandson' : 'grandma';
const ga = who => who === OWNER ? '내가' : NAME[who] + josa(NAME[who]);
/* 소리 없음: 읽어 주는 목소리는 쓰지 않아요 (보낸 목소리 녹음만 재생) */
function speak(t){ return; try { const u = new SpeechSynthesisUtterance(t); u.lang = 'ko-KR'; u.rate = .85; speechSynthesis.cancel(); speechSynthesis.speak(u); } catch(e){} }
function josa(w){ const c = w.charCodeAt(w.length-1); return (c >= 0xAC00 && c <= 0xD7A3 && (c-0xAC00)%28 !== 0) ? '이' : '가'; }
const painText = parts => parts.length ? parts.join(', ') + josa(parts[parts.length-1]) + ' 아파요' : '';

/* ---------- poses (이름 바꾸기 가능) ---------- */
const POSE = {
  nod:   {name:'끄덕끄덕',     guide:'괜찮으면 고개를 네 번 끄덕여요', cls:'끄덕'},
  shake: {name:'도리도리',     guide:'힘들면 고개를 좌우로 네 번 저어요', cls:'도리도리'},
  head:  {name:'머리에 손 올리기', guide:'한 손을 머리에 올리고 4초 기다려요', rec:false, cls:'머리에손'},
  arm:   {name:'팔 위로 들어 만세', guide:'잘 잤으면 두 팔을 위로 올리고 4초 기다려요', cls:'팔위로'},
  circle:{name:'양손 모아 내밀기', guide:'두 손등이 보이게 모아 앞으로 내밀어요', rec:true, cls:'동그라미'},
  ok:    {name:'OK 사인',      guide:'한 손으로 OK나 O 모양을 만들어 얼굴 옆에 들어요', rec:true, cls:'OK'},
  cheek: {name:'손 볼에 대기', guide:'두 손을 모아 볼에 대요', rec:true, cls:'볼에손'},
  chest: {name:'가슴에 두 손',  guide:'두 손을 가슴에 얹어요', rec:true, cls:'가슴에손'},
  wave:  {name:'양손 흔들기',   guide:'두 손을 좌우로 흔들어요', cls:'손흔들기'}
};

/* ---------- items ---------- */
const hourNow = () => ({morning:8, day:13, night:22})[DEMO_TIME] || new Date().getHours();
const mealWord = () => { const h = hourNow(); return h < 11 ? '아침' : h < 17 ? '점심' : '저녁'; };
const ITEM = {
  condition:{label:'컨디션', poses:['nod','shake'], q:() => '오늘 몸은 괜찮아요?', yes:'괜찮아요', no:'좀 힘들어요'},
  arm:      {label:'밤잠', poses:['arm'],   q:() => '어젯밤 잘 잤어요?', exercise:true},
  meal:     {label:'식사',   poses:['circle'], q:() => '식사하셨어요?', yes:'식사했어요', no:'아직이에요'},
  med:      {label:'약',     poses:['ok'],     q:() => '약 먹었어요?', yes:'약 먹었어요', no:'아직이에요'},
  sleep:    {label:'잠자리', poses:['cheek'],  q:() => '이제 잘 거예요?', yes:'잘게요', no:'아직이에요'},
  pain:     {label:'아픈 곳', poses:['head']},
  love:     {label:'긍정', poses:['chest'], reply:true},
  greet:    {label:'인사', poses:['wave'], reply:true},
  voice:    {label:'목소리', poses:[], reply:true}
};
/* 포즈 추가·삭제: 삭제한 항목은 HIDDEN, 추가한 포즈는 custom 항목 */
const HIDDEN = {};
const live = id => !HIDDEN[id];
const CUSTOM = [];
const BASE_STATUS = ['condition','pain','arm','meal','med','sleep'];
const BASE_COUNTED = ['condition','arm','meal','med','sleep'];
const STATUS = { filter: f => BASE_STATUS.filter(live).filter(f), map: f => BASE_STATUS.filter(live).map(f) };
const COUNTED = { get length(){ return BASE_COUNTED.filter(live).length; }, filter: f => BASE_COUNTED.filter(live).filter(f) };
function slotItems(){
  const h = hourNow(); let a;
  if (h >= 5 && h < 11) a = ['condition','arm','med'];
  else if (h >= 11 && h < 21) a = ['meal','med'];
  else a = ['sleep'];
  return a.filter(live);
}
const slotName = () => { const h = hourNow(); return h >= 5 && h < 11 ? '아침' : h < 17 && h >= 11 ? '낮' : h >= 17 && h < 21 ? '저녁' : '밤'; };

const blank = () => ({condition:null, pain:[], arm:0,  meal:null, med:null, sleep:null});
const today = {grandma:blank(), grandson:{condition:'yes', pain:[], arm:.8,  meal:'yes', med:null, sleep:null}};
const stamps = {grandma:0, grandson:0};
const received = {grandma:[], grandson:[]};
const asked = {grandma:[], grandson:[]};
let MODE = 'send';
const skipped = {};
const isDone = (who, id) => id === 'arm' ? today[who][id] > 0 : today[who][id] !== null;
const doneCount = who => COUNTED.filter(id => id === 'arm' ? today[who][id] > 0 : today[who][id] === 'yes').length;

/* week */
const WD = ['일','월','화','수','목','금','토'];
const week = []; let selDay = 6;
(function(){
  const S = [
    [{condition:'yes',pain:[],arm:.6,meal:'yes',med:'yes',sleep:'yes'},{condition:'yes',pain:[],arm:.9,meal:'yes',med:null,sleep:'yes'}],
    [{condition:'no',pain:['무릎'],arm:.5,meal:'yes',med:'yes',sleep:'yes'},{condition:'yes',pain:[],arm:.9,meal:'no',med:null,sleep:'yes'}],
    [{condition:'yes',pain:[],arm:.62,meal:'yes',med:'yes',sleep:'yes'},{condition:'no',pain:['목'],arm:.85,meal:'yes',med:null,sleep:'yes'}],
    [{condition:'yes',pain:[],arm:.65,meal:'no',med:'yes',sleep:'yes'},{condition:'yes',pain:[],arm:.9,meal:'yes',med:null,sleep:'yes'}],
    [{condition:'yes',pain:[],arm:.66,meal:'yes',med:'yes',sleep:'yes'},{condition:'yes',pain:[],arm:.92,meal:'yes',med:null,sleep:'yes'}],
    [{condition:'yes',pain:[],arm:.7,meal:'yes',med:'yes',sleep:'yes'},{condition:'no',pain:[],arm:.8,meal:'yes',med:null,sleep:'yes'}]
  ];
  const now = new Date();
  for (let i = 6; i >= 0; i--){ const d = new Date(now); d.setDate(now.getDate() - i); const s = S[6-i]; week.push({date:d, sample:!!s, data:s ? {grandma:s[0], grandson:s[1]} : today}); }
})();

/* ---------- icons ---------- */
const K = '#111111', T = '#006D73', TL = '#B8F2F4', R = '#A51D25';
const sv = (inner, cls, vb) => '<svg class="'+(cls||'ic')+'" viewBox="'+(vb||'0 0 48 48')+'" aria-hidden="true">'+inner+'</svg>';
/* 아이콘: 단색 면 + 같은 계열의 진한 테두리 + 작은 하이라이트 (그라데이션 없음) */
const PAL = {
  sun:'#FFD76A', sunD:'#C9962A', ink:'#5A3E1B', blush:'#FF9E8A',
  blue:'#CFDCEC', blueD:'#7F93B0', sky:'#7CC4E8', skyD:'#2F7FA8',
  teal:'#01DCE3', tealD:'#006D73', tealL:'#CCF6F8',
  rice:'#FFFFFF', riceD:'#B9B2A6', bowl:'#F2A65A', bowlD:'#B8732E', stick:'#8B5E3C',
  skin:'#FFDDBB', skinD:'#C98E5A', red:'#FF6B6B', redD:'#C83A3A', stamp:'#D9453F',
  gray:'#EEF0F3', grayD:'#B8BFC8', grayI:'#9AA3AE', hi:'#FFFFFF'
};
/* 아이콘: 테두리 없이 단색 면 + 작은 하이라이트 (그라데이션 없음) */
const IC = {
  condition(v, c){
    if (v === 'no') return sv(
      '<circle cx="24" cy="25" r="19" fill="'+PAL.blue+'"/>'+
      '<ellipse cx="17" cy="17" rx="4" ry="2.4" fill="'+PAL.hi+'" opacity=".7"/>'+
      '<path d="M14 22.5q3.5 2.5 7 0M27 22.5q3.5 2.5 7 0" fill="none" stroke="'+PAL.ink+'" stroke-width="2.4" stroke-linecap="round"/>'+
      /* 입꼬리가 내려간 슬픈 입 + 오른쪽 눈 아래 눈물 한 방울 */
      '<path d="M17.5 35.5q6.5-5.5 13 0" fill="none" stroke="'+PAL.ink+'" stroke-width="2.6" stroke-linecap="round"/>'+
      '<path d="M33.5 25.6c1.6 2.4 2.5 3.6 2.5 4.8a2.5 2.5 0 0 1-5 0c0-1.2.9-2.4 2.5-4.8z" fill="'+PAL.sky+'"/>', c);
    if (!v) return sv(
      '<circle cx="24" cy="25" r="19" fill="'+PAL.gray+'"/>'+
      '<circle cx="18" cy="23" r="2.2" fill="'+PAL.grayI+'"/><circle cx="30" cy="23" r="2.2" fill="'+PAL.grayI+'"/>'+
      '<path d="M19 32h10" stroke="'+PAL.grayI+'" stroke-width="2.4" stroke-linecap="round"/>', c);
    return sv(
      '<circle cx="24" cy="25" r="19" fill="'+PAL.sun+'"/>'+
      '<ellipse cx="17" cy="16.5" rx="4.5" ry="2.6" fill="'+PAL.hi+'" opacity=".75"/>'+
      '<circle cx="18" cy="23" r="2.4" fill="'+PAL.ink+'"/><circle cx="30" cy="23" r="2.4" fill="'+PAL.ink+'"/>'+
      '<path d="M18 30q6 6 12 0" fill="none" stroke="'+PAL.ink+'" stroke-width="2.6" stroke-linecap="round"/>', c);
  },
  arm(v, c){
    const h = Math.max(0, Math.min(1, v||0))*30;
    return sv(
      '<rect x="13" y="8" width="22" height="36" rx="8" fill="'+PAL.tealL+'"/>'+
      '<rect x="16.5" y="'+(41-h).toFixed(1)+'" width="15" height="'+h.toFixed(1)+'" rx="5" fill="'+PAL.teal+'"/>'+
      '<rect x="19" y="'+(Math.min(39, 43-h)).toFixed(1)+'" width="3" height="'+Math.max(0, h-6).toFixed(1)+'" rx="1.5" fill="'+PAL.hi+'" opacity=".55"/>'+
      '<path d="M27 1a5.5 5.5 0 1 0 4.4 8.2 4.4 4.4 0 0 1-4.4-8.2z" fill="'+PAL.sun+'"/>', c);
  },
  meal(v, c){
    /* 밥그릇(민트) + 오른쪽에 짧고 뭉툭한 회색 숟가락 */
    const f = v === 'yes', bowl = f ? PAL.teal : PAL.gray, foot = f ? '#00B5BD' : PAL.grayD, U = '#A7AFB9';
    return sv(
      (f ? '<path class="fill" d="M7 24c0-7.2 6-11 13.5-11S34 16.8 34 24z" fill="#F3EEE3"/>' : '')+
      '<path d="M3 24h35c0 9.4-7.4 15.8-17.5 15.8S3 33.4 3 24z" fill="'+bowl+'"/>'+
      '<rect x="13.5" y="38.5" width="14" height="4.5" rx="2.25" fill="'+foot+'"/>'+
      '<ellipse cx="42.5" cy="20" rx="3.8" ry="5" fill="'+U+'"/><rect x="41" y="22" width="3" height="17" rx="1.5" fill="'+U+'"/>', c);
  },
  med(v, c){
    const ok = v === 'yes';
    /* 약병: 라벨에 알약(캡슐) 그림 */
    const pA = ok ? PAL.red : PAL.grayI, pB = ok ? PAL.sun : '#D5DAE0';
    return sv(
      '<rect x="13" y="4.5" width="22" height="8" rx="3" fill="'+(ok ? PAL.skyD : PAL.grayD)+'"/>'+
      '<rect x="10.5" y="11" width="27" height="32" rx="7" fill="'+(ok ? PAL.sky : PAL.gray)+'"/>'+
      '<rect x="14.5" y="18.5" width="19" height="16" rx="3.5" fill="#fff"/>'+
      '<g transform="translate(24 26.5) rotate(-35)"><rect x="-7.5" y="-3.4" width="15" height="6.8" rx="3.4" fill="'+pB+'"/><path d="M0 -3.4H-4.1a3.4 3.4 0 0 0 0 6.8H0z" fill="'+pA+'"/></g>'+
      '<rect x="13.5" y="14" width="3" height="25" rx="1.5" fill="#fff" opacity=".45"/>', c);
  },
  sleep(v, c){
    const on = v === 'yes';
    return sv(
      '<path d="M29 6.5a17.5 17.5 0 1 0 12.4 26.8A14.5 14.5 0 0 1 29 6.5z" fill="'+(on ? PAL.sun : PAL.gray)+'"/>'+
      '<ellipse cx="15" cy="20" rx="2.6" ry="4.5" fill="'+PAL.hi+'" opacity=".6" transform="rotate(25 15 20)"/>'+
      (on ? '<path d="M39 5.5l1.9 3.9 4.3.6-3.1 3 .7 4.3-3.8-2-3.8 2 .7-4.3-3.1-3 4.3-.6z" fill="'+PAL.sunD+'"/>' : ''), c);
  },
  pain(parts, c){ return bodySVG(parts || [], 'front', false, c); },
  stamp(_, c){
    return sv(
      '<circle cx="24" cy="24" r="21" fill="#FFE1DE"/>'+
      '<circle cx="24" cy="24" r="16.5" fill="none" stroke="'+PAL.stamp+'" stroke-width="1.4" stroke-dasharray="2 2" opacity=".7"/>'+
      '<path d="M24 34s-9.5-5.6-9.5-12.3A5.2 5.2 0 0 1 24 19a5.2 5.2 0 0 1 9.5 2.7C33.5 28.4 24 34 24 34z" fill="'+PAL.stamp+'"/>', c);
  },
  custom(_, c){
    return sv(
      '<path d="M24 4l5.8 11.8 13 1.9-9.4 9.2 2.2 13L24 33.8 12.4 39.9l2.2-13-9.4-9.2 13-1.9z" fill="'+PAL.sun+'"/>'+
      '<ellipse cx="19" cy="19" rx="2.4" ry="3.6" fill="#fff" opacity=".6" transform="rotate(35 19 19)"/>', c);
  },
  heart(_, c){
    return sv(
      '<path d="M24 42S5.5 31.5 5.5 18A10 10 0 0 1 24 12.3 10 10 0 0 1 42.5 18C42.5 31.5 24 42 24 42z" fill="'+PAL.red+'"/>'+
      '<ellipse cx="15" cy="18" rx="3" ry="4.5" fill="'+PAL.hi+'" opacity=".6" transform="rotate(-30 15 18)"/>', c);
  },
  wave(_, c){
    /* 흔드는 손: 노란 손바닥 + 양옆 흔들림 선 */
    const Y = PAL.sun, L = PAL.sunD;
    return sv(
      '<g transform="rotate(-16 24 28)">'+
        '<rect x="12.6" y="9" width="5.6" height="20" rx="2.8" fill="'+Y+'"/>'+
        '<rect x="18.9" y="6" width="5.6" height="22" rx="2.8" fill="'+Y+'"/>'+
        '<rect x="25.2" y="7.5" width="5.6" height="21" rx="2.8" fill="'+Y+'"/>'+
        '<rect x="31.5" y="12" width="5.2" height="17" rx="2.6" fill="'+Y+'"/>'+
        '<rect x="12.6" y="21" width="24.1" height="21" rx="10" fill="'+Y+'"/>'+
        '<rect x="31" y="24" width="6" height="15" rx="3" fill="'+Y+'" transform="rotate(34 34 37)"/>'+
      '</g>'+
      '<path d="M7 9q-3.5 4.5-1 10M11 6.5q-3 3.5-1.6 7.5M41 6q3.5 4.5 1 10M37.5 3.5q3 3.5 1.6 7.5" fill="none" stroke="'+L+'" stroke-width="2.2" stroke-linecap="round"/>', c);
  },
  mic(_, c){
    return sv(
      '<rect x="16.5" y="4" width="15" height="25" rx="7.5" fill="'+PAL.teal+'"/>'+
      '<path d="M20 12h8M20 17h8M20 22h8" stroke="'+PAL.tealL+'" stroke-width="2" stroke-linecap="round"/>'+
      '<rect x="19" y="7" width="2.6" height="10" rx="1.3" fill="#fff" opacity=".6"/>'+
      '<path d="M10 21a14 14 0 0 0 28 0" fill="none" stroke="'+PAL.tealD+'" stroke-width="2.8" stroke-linecap="round"/>'+
      '<path d="M24 35v6M18 43h12" stroke="'+PAL.tealD+'" stroke-width="2.8" stroke-linecap="round"/>', c);
  },
  check(col){ return '<svg viewBox="0 0 24 24" fill="none" stroke="'+(col||'#fff')+'" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l5 5 9-10"/></svg>'; }
};
const REPLY_ICON = {love:'heart', greet:'wave', voice:'mic', custom:'custom'};
const RECV_ICON = {love:'stamp', greet:'wave', voice:'mic', custom:'custom', clip:'custom', status:'custom'};

/* body map */
/* 몸 그림: 통통하고 동글동글한 인형 모양. 앞모습엔 컨디션 아이콘과 같은 웃는 얼굴 */
function bodyShapes(view){
  /* 모든 부위를 따로 누를 수 있어요. 좌우는 본인 기준 (앞모습은 화면 왼쪽이 오른쪽), 앞뒤도 따로 */
  const f = view === 'front';
  const side = sx => (f ? sx < 0 : sx > 0) ? '오른' : '왼';
  const nm = (sx, a, b) => side(sx) + (f ? a : b);
  const arm = sx => [
    ['circle',{cx:60+sx*28,cy:73,r:7}, nm(sx,'쪽 어깨','쪽 어깨 뒤')],
    /* 팔 전체 길이는 그대로, 위팔·아래팔을 조금씩 줄이고 사이에 팔꿈치 */
    ['rect',{x:-9,y:0,width:18,height:24,rx:9,transform:'translate('+(60+sx*33)+' 76) rotate('+(-sx*16)+')'}, nm(sx,'쪽 위팔','쪽 위팔 뒤')],
    ['circle',{cx:60+sx*41,cy:104,r:6}, nm(sx,'쪽 팔꿈치','쪽 팔꿈치 뒤')],
    ['rect',{x:-8.5,y:0,width:17,height:20,rx:8.5,transform:'translate('+(60+sx*42.7)+' 109.6) rotate('+(-sx*12)+')'}, nm(sx,'쪽 아래팔','쪽 아래팔 뒤')],
    ['circle',{cx:60+sx*45,cy:132,r:7.5}, nm(sx,'손','손등')]
  ];
  const leg = sx => { const o = sx < 0 ? 0 : 25; return [
    ['rect',{x:36+o,y:136,width:23,height:32,rx:11.5}, nm(sx,'쪽 허벅지','쪽 허벅지 뒤')],
    ['circle',{cx:47.5+o,cy:175,r:7.5}, nm(sx,'쪽 무릎','쪽 오금')],
    ['rect',{x:39+o,y:182,width:17,height:26,rx:8.5}, nm(sx,'쪽 정강이','쪽 종아리')],
    ['ellipse',{cx:47+(sx < 0 ? 0 : 26),cy:212,rx:10,ry:7}, nm(sx,'발','쪽 발뒤꿈치')]
  ]; };
  return [
    ['circle',{cx:60,cy:32,r:22}, f?'얼굴':'뒷머리'],
    ['rect',{x:50,y:53,width:20,height:12,rx:6}, f?'목':'뒷목'],
    ...arm(-1), ...arm(1),
    ['rect',{x:34,y:62,width:52,height:52,rx:20}, f?'가슴':'등'],
    ['rect',{x:35,y:112,width:50,height:28,rx:14}, f?'배':'허리'],
    ...leg(-1), ...leg(1)
  ];
}
function bodySVG(parts, view, interactive, cls){
  const one = v => bodyShapes(v).map(([t, a, p]) => {
    const at = Object.keys(a).map(k => k+'="'+a[k]+'"').join(' ');
    if (!p) return '<'+t+' '+at+' class="bn"/>';
    const on = parts.indexOf(p) !== -1;
    return '<'+t+' '+at+' class="bp'+(on?' on':'')+'" data-part="'+p+'"'+(interactive?' role="button" tabindex="0" aria-label="'+p+'" aria-pressed="'+on+'"':'')+(on && !interactive ? ' style="fill:#FF6B6B"' : '')+'/>';
  }).join('');
  /* 따라 하기 안내 인물과 같은 얼굴 비율 (머리 반지름 34 기준 → 22로 축소) */
  const face = '<g pointer-events="none"><circle cx="52.2" cy="32" r="2.6" fill="'+PAL.ink+'"/><circle cx="67.8" cy="32" r="2.6" fill="'+PAL.ink+'"/><circle cx="47.7" cy="39.8" r="3.2" fill="#FFB0BC"/><circle cx="72.3" cy="39.8" r="3.2" fill="#FFB0BC"/><path d="M54.8 42.4q5.2 4.5 10.4 0" fill="none" stroke="'+PAL.ink+'" stroke-width="2.3" stroke-linecap="round"/></g>';
  const both = v => one(v) + (v === 'front' ? face : '');
  if (interactive) return '<svg viewBox="0 0 120 228" role="group" aria-label="'+(view==='front'?'앞모습':'뒷모습')+'">'+both(view)+'</svg>';
  return '<svg class="'+(cls||'ic')+'" viewBox="0 0 250 228" aria-hidden="true"><g>'+both('front')+'</g><g transform="translate(130 0)">'+both('back')+'</g></svg>';
}

/* demo motion */
/* 안내 인물: 테두리 없음. 얼굴은 이목구비 비율 그대로 1.25배 */
const HAND_C = '#00AEB8';   /* 손·팔: 몸보다 살짝 진한 민트 (몸 위에 겹쳐도 보이게) */
const HEAD = '<g transform="translate(120 80) scale(1.25) translate(-120 -80)"><circle cx="120" cy="80" r="34" fill="'+PAL.teal+'"/><circle cx="108" cy="80" r="4" fill="'+PAL.ink+'"/><circle cx="132" cy="80" r="4" fill="'+PAL.ink+'"/><circle cx="101" cy="92" r="5" fill="#FFB0BC"/><circle cx="139" cy="92" r="5" fill="#FFB0BC"/><path d="M112 94q8 7 16 0" fill="none" stroke="'+PAL.ink+'" stroke-width="3.5" stroke-linecap="round"/></g>';
const BODY = '<path d="M50 260c0-70 30-110 70-110s70 40 70 110z" fill="'+PAL.teal+'"/>';
const HAND = (x, y, r) => HF(x, y, {s:(r||16)/14});
/* 손가락이 있는 손: 손바닥 가운데(0,0) 기준, 손가락이 위(-y)로. kind: open | ok */
function HF(x, y, o){
  o = o || {}; const sc = (o.s || 1.2)*1.05, rot = o.r || 0, fx = o.flip ? -1 : 1, kind = o.kind || 'open';
  const F = o.c || HAND_C;
  let g;
  if (kind === 'ok'){
    /* OK: 짧고 통통한 세 손가락이 부채꼴로 펼쳐지고, 엄지와 검지가 동그라미 */
    const fg = (tx, ty, r, w, h) => '<rect x="'+(-w/2)+'" y="'+(-h)+'" width="'+w+'" height="'+(h+4)+'" rx="'+(w/2)+'" transform="translate('+tx+' '+ty+') rotate('+r+')"/>';
    g = '<g fill="'+F+'">'+fg(3, -3, 6, 5.5, 18)+fg(9.5, -1.5, 18, 5.5, 16.5)+fg(15, 2, 32, 5.5, 12.5)+
        '<rect x="-9" y="-5" width="25" height="21" rx="10"/></g>'+
        '<path d="M-1 -3 C-3 -12 -13 -12 -15 -5 M-5 9 C-10 10 -14 6 -15 1" fill="none" stroke="'+F+'" stroke-width="5.5" stroke-linecap="round"/>';
  } else if (kind === 'palm'){
    /* 손바닥 쪽: 손가락 사이 선과 손금이 보여서 '손바닥을 보여 주는 손'으로 읽혀요 */
    const L = '#008790';
    g = '<g fill="'+F+'" transform="translate(-24.6 -31.5)">'+
        '<rect x="12.6" y="8" width="5.6" height="22" rx="2.8"/><rect x="18.9" y="5" width="5.6" height="24" rx="2.8"/>'+
        '<rect x="25.2" y="6.5" width="5.6" height="23" rx="2.8"/><rect x="31.5" y="11" width="5.2" height="19" rx="2.6"/>'+
        '<rect x="12.6" y="21" width="24.1" height="21" rx="10"/>'+
        '<rect x="31" y="24" width="6" height="15" rx="3" transform="rotate(34 34 37)"/></g>'+
        '<g transform="translate(-24.6 -31.5)" fill="none" stroke="'+L+'" stroke-linecap="round">'+
        '<path d="M18.5 11v11M24.8 9v12M31.1 13v9" stroke-width="1.1" opacity=".7"/>'+
        '<path d="M16 29q8 4 17-1M18 35q6 2 12-2" stroke-width="1.4" opacity=".75"/></g>';
  } else {
    /* 펼친 손: 인사 아이콘과 같은 모양 (손가락 4개 + 엄지) */
    g = '<g fill="'+F+'" transform="translate(-24.6 -31.5)">'+
        '<rect x="12.6" y="9" width="5.6" height="20" rx="2.8"/><rect x="18.9" y="6" width="5.6" height="22" rx="2.8"/>'+
        '<rect x="25.2" y="7.5" width="5.6" height="21" rx="2.8"/><rect x="31.5" y="12" width="5.2" height="17" rx="2.6"/>'+
        '<rect x="12.6" y="21" width="24.1" height="21" rx="10"/>'+
        '<rect x="31" y="24" width="6" height="15" rx="3" transform="rotate(34 34 37)"/></g>';
  }
  return '<g transform="translate('+x+' '+y+') rotate('+rot+') scale('+(fx*sc)+' '+sc+')">'+g+'</g>';
}


function demoSVG(p){
  let s = '';
  if (p === 'nod') s = BODY + '<g class="a a-nod">'+HEAD+'</g>';
  if (p === 'shake') s = BODY + '<g class="a a-shake">'+HEAD+'</g>';
  /* 머리에 손 올리기: 다른 시범과 같은 굵기의 팔을 살짝만 구부려서 (팔 길이는 그대로), 손바닥을 정수리에 얹은 모습 */
  if (p === 'head') s = '<polyline points="168,194.5 174,125.5 160,58" fill="none" stroke="'+PAL.teal+'" stroke-width="19" stroke-linecap="round" stroke-linejoin="round"/>' + BODY + HEAD + '<g class="a a-pat">'+HF(142,47,{r:-70, s:1.1, flip:true})+'</g>';
  if (p === 'arm') s = '<g class="a a-al"><line x1="92" y1="168" x2="92" y2="236" stroke="'+PAL.teal+'" stroke-width="19" stroke-linecap="round"/>'+HF(92,254,{r:180, s:.95})+'</g><g class="a a-ar"><line x1="148" y1="168" x2="148" y2="236" stroke="'+PAL.teal+'" stroke-width="19" stroke-linecap="round"/>'+HF(148,254,{r:180, s:.95, flip:true})+'</g>' + BODY + HEAD;
  /* 양손 모아 내밀기: 아래에서 두 손이 가운데로 모였다가, 앞으로 살짝 내밀기 */
  if (p === 'circle') s = BODY + HEAD + '<g class="a a-offer"><g class="a a-hl">'+HF(105,198,{r:-30, s:1.08, flip:true})+'</g><g class="a a-hr">'+HF(135,198,{r:30, s:1.08})+'</g></g>';
  if (p === 'ok') s = BODY + HEAD + '<g class="a a-pulse" style="transform-origin:201px 106px">'+HF(201,106,{kind:'ok', s:1.5, r:4})+'</g>';
  if (p === 'cheek') s = BODY + '<g class="a a-tilt">'+HEAD+'</g><g class="a a-cheek">'+HF(184,104,{r:-18, s:.95, flip:true})+HF(188,108,{r:-18, s:.95})+'</g>';
  if (p === 'chest') s = BODY + HEAD + '<g class="a a-cl">'+HF(104,194,{r:65, s:1})+'</g><g class="a a-cr">'+HF(136,204,{r:-65, s:1, flip:true})+'</g>';
  /* 인사: 손바닥이 앞을 보도록 엄지를 몸 안쪽으로, 팔은 다른 시범처럼 굵은 몸색 */
  if (p === 'wave') s = BODY + HEAD + '<g class="a a-wl"><line x1="70" y1="152" x2="70" y2="205" stroke="'+PAL.teal+'" stroke-width="19" stroke-linecap="round"/>'+HF(66,146,{s:1.1})+'</g><g class="a a-wr"><line x1="170" y1="152" x2="170" y2="205" stroke="'+PAL.teal+'" stroke-width="19" stroke-linecap="round"/>'+HF(174,146,{s:1.1, flip:true})+'</g>';
  if (p === 'custom') s = '<circle cx="120" cy="130" r="80" fill="#fff" stroke="'+T+'" stroke-width="5" stroke-dasharray="10 10"/><text x="120" y="138" text-anchor="middle" font-size="22" font-weight="700" fill="'+K+'" font-family="Noto Sans KR,sans-serif">녹화한 몸짓</text>';
  return '<svg viewBox="-34 -14 308 288" role="img" aria-label="'+esc(POSE[p] ? POSE[p].name : '')+' 시범 모션">'+s+'</svg>';
}

/* ---------- 대답하는 모습 녹화 (할머니 쪽): 카메라 + 스티커를 작은 그림 여러 장으로 ---------- */
const CLIPS = {grandma:{}, grandson:{}};
const CLIPTXT = {grandma:{}, grandson:{}};
const CIDX = {};  /* 기록용: 날짜 → {항목: 대답 말} (영상이 있는 칸) */
const CLIPCACHE = {};
/* 같은 날 같은 항목에 다시 대답하면 영상이 새것으로 바뀌어요.
   예전에는 처음 불러온 영상을 계속 기억해 두고 다시 꺼내 써서, 새 대답이 와도 처음 영상이 보였어요.
   이제는 알고 있는 가장 최근 대답 시각(CLIPT)보다 오래된 영상이면 서버에서 다시 받아요 */
const CLIPT = {};
function getClip(role, k, item, minT){
  const key = role+'/'+k+'/'+item, need = Math.max(minT || 0, CLIPT[key] || 0);
  if (CLIPCACHE[key] && (CLIPCACHE[key].t || 0) >= need) return Promise.resolve(CLIPCACHE[key]);
  if (!SYNC.on) return Promise.resolve(null);
  return SYNC.root().child('clips/'+role+'/'+k+'/'+item).get().then(sn => { const v = sn.val(); if (v && v.frames) CLIPCACHE[key] = v; return v; }).catch(() => null);
}  /* 영상마다 실제 대답 말 (답장할 때 무엇에 답했는지) */
const REC = {
  on:false, frames:[], after:-1, tm:null, cv:null, st:null, item:null, label:'', v:null,
  FPS:8, PRE:16, POST:18,
  start(){ this.cancel(); this.on = true; this.frames = []; this.after = -1; this.tm = setInterval(() => this.tick(), 1000/this.FPS); },
  cancel(){ clearInterval(this.tm); this.tm = null; this.on = false; this.frames = []; this.after = -1; this.st = null; },
  tick(){
    const src = (typeof cnv !== 'undefined' && cnv) ? cnv.elt : null; if (!src || !window.P5CAM || P5CAM.state !== 'ready' || !src.width) return;
    const W = 240, H = Math.min(320, Math.round(W*src.height/src.width));
    if (!this.cv){ this.cv = document.createElement('canvas'); }
    const cv = this.cv; cv.width = W; cv.height = H; const g = cv.getContext('2d');
    g.drawImage(src, 0, 0, W, H);
    if (this.after >= 0 && this.st && this.st.complete){
      const sz = W*.34*((STICK && STICK.s) || 1), x = ((STICK && STICK.x) || 50)/100*W, y = ((STICK && STICK.y) || 30)/100*H;
      g.drawImage(this.st, x - sz/2, y - sz/2, sz, sz);
    }
    try { this.frames.push(cv.toDataURL('image/jpeg', .62)); } catch(e){ return this.cancel(); }
    if (this.after < 0){ if (this.frames.length > this.PRE) this.frames.shift(); }
    else if (++this.after >= this.POST) this.finish();
  },
  pain:null,  /* 아픈 곳: 머리에 손 대기 영상을 찍어 두고, 몸 그림에서 고르면 그 말과 함께 보내요 */
  mark(id, v, extra, label){
    if (!this.on) return;
    this.item = id; this.v = v; this.label = label; this.after = 0;
    const svg = (ITEM[id].custom ? IC.custom(null, 's') : IC[id](id === 'arm' ? (extra && extra.value) : id === 'pain' ? [] : v, 's'))
      .replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" width="192" height="192" ');
    const img = new Image(); img.src = 'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg); this.st = img;
  },
  finish(){
    clearInterval(this.tm); this.tm = null; this.on = false;
    const frames = this.frames.slice(); this.frames = []; this.after = -1;
    if (frames.length < 8) return;
    if (this.item === 'pain'){ this.pain = frames; return; }
    CLIPS[OWNER][this.item] = frames;
    deliver({type:'clip', item:this.item, text:this.label, frames});
  }
};
/* 몸 그림에서 고른 뒤: 영상이 다 찍혔으면 바로, 아직 찍는 중이면 끝나는 대로 보내요 */
function sendPainClip(text, tries){
  if (REC.pain){ const f = REC.pain; REC.pain = null; CLIPS[OWNER].pain = f; deliver({type:'clip', item:'pain', text, frames:f}); return; }
  if (REC.on && REC.item === 'pain' && (tries || 0) < 20) setTimeout(() => sendPainClip(text, (tries || 0) + 1), 250);
}
let CLIP_T = null;
/* 아픈 곳: 영상 대신 할머니가 누른 곳이 빨갛게 표시된 몸 그림을 크게 */
function openPainView(parts, noReply){
  if (!parts || !parts.length) return;
  clearInterval(CLIP_T);
  $('clipView').classList.add('on', 'body'); $('clipBody').innerHTML = bodySVG(parts, 'front', false);  /* 앞모습·뒷모습이 함께 그려져요 */
  const text = painText(parts); $('clipCap').textContent = text;
  const rp = !isG() && !noReply; $('clipView').classList.toggle('reply', rp); REPLY_TO = rp ? {text, item:'pain'} : null; if (rp) renderReplyBtns();
}
document.addEventListener('click', e => {
  const c = e.target.closest('[data-pview]'); if (c) return openPainView(today[c.getAttribute('data-pview')].pain);
  const w = e.target.closest('[data-wpain]'); if (w) return openPainView(WPAIN[w.getAttribute('data-wpain')], true);
});
const WPAIN = {};
function openClip(frames, cap, re, item, noReply){
  if (!frames || !frames.length) return;
  $('clipView').classList.remove('body');
  clearInterval(CLIP_T); let i = 0, hold = 0;
  $('clipCap').textContent = cap || ''; $('clipImg').src = frames[0]; $('clipView').classList.add('on');
  const rp = !isG() && !noReply;  /* 기록에서 열면 보기만, 답장은 할머니의 오늘에서만 */ $('clipView').classList.toggle('reply', rp); REPLY_TO = rp ? {text:re || cap || '', item:item || ''} : null; if (rp) renderReplyBtns();
  CLIP_T = setInterval(() => { if (i >= frames.length - 1){ if (++hold < 6) return; hold = 0; i = 0; } else i++; $('clipImg').src = frames[i]; }, 1000/REC.FPS);
}
function closeClip(keep){ if (keep !== true && V.recording && V.cancel) V.cancel(); clearInterval(CLIP_T); $('clipView').classList.remove('on'); if (keep !== true) REPLY_TO = null; }
$('clipClose').onclick = () => closeClip();
$('clipView').addEventListener('click', e => { if (e.target === $('clipView')) closeClip(); });
/* 답장은 버튼만 누르면 바로 가요 (포즈 없이) */
$('clipView').addEventListener('click', e => {
  const b = e.target.closest('[data-qreply]'); if (!b || isG()) return;
  const id = b.getAttribute('data-qreply'), pt = other(OWNER);
  closeClip(true);
  if (id === 'love'){ stamps[pt]++; SYNC.stamp(pt); }
  deliver({type:id, from:OWNER}); showSent(id, 'reply');
});
document.addEventListener('click', e => {
  const c = e.target.closest('[data-clip]'); if (!c) return;
  const [who, id] = c.getAttribute('data-clip').split(':');
  const it = ITEM[id], v = today[who][id];
  openClip(CLIPS[who][id], typeof v === 'string' ? (id === 'condition' ? (v === 'yes' ? '괜찮아요' : '좀 힘들어요') : (v === 'yes' ? it.yes : it.no)) : id === 'arm' ? '잘 잤어요' : id === 'pain' && Array.isArray(v) && v.length ? painText(v) : it.label, CLIPTXT[who][id], id);
});

/* ---------- routing ---------- */
let cur = 'home';
const NO_NAV = ['question','pose','sent','pain','choose','pair','peer'];
/* 버전: 할머니(grandma) = 안부를 보내는 쪽, 나(grandson) = 지켜보고 답장하는 쪽 */
const isG = () => OWNER === 'grandma';
const HOMEV = () => isG() ? 'home' : 'their';
function go(name){
  if (name === 'home' && !isG()) name = 'their';
  if (name === 'my') name = isG() ? 'week' : 'their';
  if ((name === 'talk' || name === 'their') && isG()) name = 'home';
  if (name === 'peer' && !isG()) name = 'their';
  cur = name;
  $('app').classList.toggle('v-g', isG()); $('app').classList.toggle('v-s', !isG());
  document.querySelectorAll('.screen').forEach(s => s.classList.toggle('on', s.id === 's-'+name));
  document.querySelectorAll('.navb').forEach(b => b.setAttribute('aria-current', b.getAttribute('data-go') === name ? 'page' : 'false'));
  $('app').classList.toggle('hidenav', isG() || NO_NAV.indexOf(name) !== -1);
  $('app').classList.toggle('wide', name === 'pose');
  if (name !== 'pose'){ TARGET = null; STICK = null; if (REC.after < 0) REC.cancel(); }
  if (name !== 'sent') $('night').classList.remove('on');
  render(name); window.scrollTo(0, 0);
}
document.addEventListener('click', e => { const b = e.target.closest('[data-go]'); if (b) go(b.getAttribute('data-go')); });

/* 시작하기 그림: 뽀글머리 할머니가 손 흔드는 모습 */
const GRAN_WAVE = '<svg viewBox="16 26 114 114" aria-hidden="true"><path d="M28 140c0-24 18-38 42-38s42 14 42 38z" fill="#A6EEF0"/><line x1="98" y1="112" x2="114" y2="74" stroke="#A6EEF0" stroke-width="13" stroke-linecap="round"/><g transform="translate(22,19) scale(.96)"><circle cx="30" cy="40" r="10" fill="#C5CBD3"/><circle cx="39" cy="30" r="10.5" fill="#C5CBD3"/><circle cx="50" cy="26" r="11" fill="#C5CBD3"/><circle cx="61" cy="30" r="10.5" fill="#C5CBD3"/><circle cx="70" cy="40" r="10" fill="#C5CBD3"/><circle cx="26" cy="52" r="8.5" fill="#C5CBD3"/><circle cx="74" cy="52" r="8.5" fill="#C5CBD3"/><circle cx="50" cy="56" r="25" fill="#FFE1CC"/><circle cx="41" cy="56" r="2.8" fill="#4A2E1F"/><circle cx="59" cy="56" r="2.8" fill="#4A2E1F"/><circle cx="35.5" cy="64" r="3.6" fill="#FFB0BC"/><circle cx="64.5" cy="64" r="3.6" fill="#FFB0BC"/><path d="M44 66q6 5 12 0" fill="none" stroke="#4A2E1F" stroke-width="2.6" stroke-linecap="round"/><circle cx="38" cy="38" r="7" fill="#C5CBD3"/><circle cx="50" cy="35" r="7.5" fill="#C5CBD3"/><circle cx="62" cy="38" r="7" fill="#C5CBD3"/></g><g class="sb-wave"><rect x="105" y="44" width="5" height="16" rx="2.5" fill="#FFE1CC"/><rect x="110.5" y="41" width="5" height="18" rx="2.5" fill="#FFE1CC"/><rect x="116" y="42" width="5" height="17" rx="2.5" fill="#FFE1CC"/><rect x="121.5" y="46" width="4.6" height="14" rx="2.3" fill="#FFE1CC"/><ellipse cx="114" cy="64" rx="10.5" ry="9" fill="#FFE1CC"/><rect x="99" y="56" width="5" height="13" rx="2.5" transform="rotate(-35 101 62)" fill="#FFE1CC"/></g></svg>';
function render(name){
  const me = OWNER, pt = other(me);
  $('navTheirLb').textContent = NAME[other(OWNER)];
  if (name === 'home'){
    $('homeAsk').innerHTML = asked[me].map((a, i) => '<div class="card teal" style="display:flex;flex-direction:column;gap:10px"><span class="row" style="gap:12px">'+askIcon(a.id)+'<span style="display:flex;flex-direction:column"><span style="font-size:19px;font-weight:400;color:#4E5968">'+ga(pt)+' 물어봤어요</span><span style="font-size:26px;font-weight:700">'+esc(askText(a.id))+'</span></span></span><button class="btn primary" type="button" data-answer="'+i+'">대답하기</button></div>').join('');
    /* 질문이 없을 때는 [시작하기]를 크고 동그랗게, 화면 가운데에 손 흔드는 그림과 함께 */
    const idle = !asked[me].length; $('s-home').classList.toggle('idle', idle);
    $('startBtn').innerHTML = '<span class="sb-ic" aria-hidden="true">'+GRAN_WAVE+'</span><span>시작하기</span>';
    $('peerDot').classList.toggle('on', PEER_NEW);
  }
  if (name === 'my') renderToday('my', me, true);
  if (name === 'their'){ renderToday('th', pt, false); renderThAsk(); }
  if (name === 'peer') renderPeer();
  if (name === 'talk') renderTalk();
  if (name === 'week') renderWeek();
  if (name === 'settings') renderSettings();
  if (name === 'choose') renderChoose();
}
function recvLabel(t, x){ if (t === 'status') return '대답했어요 · '+esc(x.text || ''); return (x && x.re ? '‘'+esc(x.re)+'’에 ' : '') + (t === 'love' ? '하트 도장을 보냈어요' : t === 'greet' ? '인사를 보냈어요' : t === 'custom' ? (w => '"'+esc(w)+'"'+(/[가-힣]$/.test(w) && (w.charCodeAt(w.length-1)-0xAC00)%28 ? '을' : '를')+' 보냈어요')(x && x.text || '') : '목소리를 보냈어요'); }

function statCard(who, id){
  const v = today[who][id], it = ITEM[id];
  let cls = 'wait', st = '아직', badge = false;
  if (id === 'condition' && v){ cls = v === 'yes' ? 'done' : 'no'; st = v === 'yes' ? '괜찮아요' : '좀 힘들어요'; badge = v === 'yes'; }
  if (id === 'pain'){ if (v.length){ cls = 'alert'; st = painText(v); } else { cls = 'none'; st = '없어요'; } }
  if (id === 'arm' && v > 0){ cls = 'done'; st = '잘 잤어요'; badge = true; }
  if (['meal','med','sleep'].indexOf(id) !== -1 && v){ cls = v === 'yes' ? 'done' : 'no'; st = v === 'yes' ? it.yes : it.no; badge = v === 'yes'; }
  const clip = id !== 'pain' && CLIPS[who] && CLIPS[who][id], pv = id === 'pain' && v.length && who !== OWNER;
  return '<div class="stat '+cls+'"'+(clip ? ' data-clip="'+who+':'+id+'"' : '')+(pv ? ' data-pview="'+who+'"' : '')+'>'+(pv ? '<span class="play"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6" fill="none" stroke="#fff" stroke-width="2.6"/><path d="M15 15l5 5" stroke="#fff" stroke-width="2.6" stroke-linecap="round"/></svg></span>' : '')+(clip ? '<span class="play"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4l13 8-13 8z" fill="#fff"/></svg></span>' : '')+IC[id](v, 'ic')+'<span class="lb">'+it.label+'</span><span class="st">'+st+'</span>'+(badge ? '<span class="badge">'+IC.check()+'</span>' : '')+'</div>';
}
/* 할머니 홈: 가장 최근 답장 하나만 크게. 목소리는 카드 전체가 듣기 버튼 */
function recvBig(who){
  const r = received[who], i = r.length - 1;
  if (i < 0) return '<span class="small">아직 받은 답장이 없어요</span>';
  const x = r[i];
  const main = x.type === 'love' ? '하트를 보냈어요' : x.type === 'voice' ? '목소리가 왔어요' : x.type === 'greet' ? '인사를 보냈어요' : x.type === 'status' ? esc(x.text || '') : x.type === 'custom' ? '"'+esc(x.text || '')+'"' : '답장이 왔어요';
  const big = x.type === 'love' ? IC.heart(null, 'ic') : x.type === 'voice' ? IC.mic(null, 'ic') : recvIcon(x);
  const re = x.reItem && IC[x.reItem] ? '<span class="rb-re" aria-hidden="true">'+IC[x.reItem](x.reItem === 'arm' ? .8 : x.reItem === 'pain' ? ['얼굴'] : 'yes', 'ic')+'</span>' : '';
  const voice = x.type === 'voice';
  return '<'+(voice ? 'button type="button" data-play="'+i+'"' : 'div')+' class="rbig'+(voice ? ' voice' : '')+'">'+
    '<span class="rb-ic">'+big+'</span><span class="rb-tx"><span class="rb-who">'+esc(NAME[other(who)])+(x.type === 'status' ? '의 대답' : '의 답장')+'</span><b>'+main+'</b>'+(voice ? '<span class="rb-sub">눌러서 듣기</span>' : '')+'</span>'+re+
    '</'+(voice ? 'button' : 'div')+'>';
}
function recvList(who, max, empty){
  const r = received[who].map((x, i) => ({x, i})).reverse().slice(0, max || 99);
  return r.length ? r.map(({x, i}) => '<div class="recv">'+recvIcon(x)+'<span>'+ga(other(who))+' '+recvLabel(x.type, x)+'</span>'+(x.type === 'voice' ? '<button type="button" data-play="'+i+'">듣기</button>' : '')+'</div>').join('') : '<span class="small">'+empty+'</span>';
}
/* ---------- 할머니: 상대의 안부 (오른쪽 위 버튼을 눌렀을 때만) ---------- */
let PEER_NEW = false;
function recvIcon(x){
  if (x.type === 'status' && x.item && IC[x.item]) return IC[x.item](x.item === 'arm' ? .8 : x.item === 'pain' ? [] : 'yes', 'ic');
  return IC[RECV_ICON[x.type]](null, 'ic');
}
const peerWord = (who, id) => { const v = today[who][id], it = ITEM[id];
  if (id === 'pain') return v.length ? painText(v) : received[OWNER].some(x => x.type === 'status' && x.item === 'pain' && new Date(x.t).toDateString() === new Date().toDateString()) ? '안 아파요' : '';
  if (id === 'arm') return v > 0 ? '잘 잤어요' : '';
  if (!v) return ''; return id === 'condition' ? (v === 'yes' ? '괜찮아요' : '좀 힘들어요') : (v === 'yes' ? it.yes : it.no); };
function renderPeer(){
  PEER_NEW = false; const pt = other(OWNER);
  $('peerGrid').innerHTML = STATUS.map(id => {
    const isAsked = asked[pt].some(a => a.id === id), wait = !peerWord(pt, id);
    let c = statCard(pt, id);
    if (id === 'pain' && wait) c = c.replace('class="stat none"', 'class="stat wait"').replace('<span class="st">없어요</span>', '<span class="st">아직</span>');
    /* 안 물어본 칸은 '물어보기', 물어본 칸은 '물어봤어요' */
    if (wait) c = c.replace('<span class="st">아직</span>', '<span class="st">'+(isAsked ? '물어봤어요' : '물어보기')+'</span>');
    return c.replace('<div class="stat ', '<div data-peer="'+id+'" class="stat ');
  }).join('');
}
function peerAsk(id){
  const pt = other(OWNER);
  if (!asked[pt].some(a => a.id === id)) asked[pt].push({id, from:OWNER});
  SYNC.ask(pt, id); speak('물어봤어요'); render('peer');
}
document.addEventListener('click', e => {
  const a = e.target.closest('[data-peerask]'); if (a){ e.stopPropagation(); return peerAsk(a.getAttribute('data-peerask')); }
  const c = e.target.closest('[data-peer]'); if (!c || e.target.closest('.again')) return;
  const id = c.getAttribute('data-peer'), pt = other(OWNER), w = peerWord(pt, id);
  if (!w){ if (!asked[pt].some(x => x.id === id)) peerAsk(id); else speak('물어봤어요'); }
  else speak(ITEM[id].label+', '+w);
});

/* ---------- 내 버전: 할머니가 물어보면 홈 위에 질문 카드 (버튼으로 대답) ---------- */
function renderThAsk(){
  const el = $('thAsk'); if (!el) return;
  el.innerHTML = asked[OWNER].filter(a => ITEM[a.id] && !ITEM[a.id].reply).map(a => {
    const id = a.id, it = ITEM[id];
    const opts = id === 'pain' ? [['pick','아픈 곳 고르기'],['none','안 아파요']] : id === 'arm' ? [['yes','잘 잤어요']] : id === 'condition' ? [['yes','괜찮아요'],['no','좀 힘들어요']] : [['yes',it.yes],['no',it.no]];
    return '<div class="askcard"><span class="aq">'+askIcon(id)+'<span style="display:flex;flex-direction:column"><span class="small">'+esc(ga(other(OWNER)))+' 물어봤어요</span><b>'+esc(askText(id))+'</b></span></span>'+
      '<span class="ab">'+opts.map(([v, t]) => '<button class="btn teal" type="button" data-sans="'+id+':'+v+'">'+esc(t)+'</button>').join('')+'</span></div>';
  }).join('');
}
document.addEventListener('click', e => {
  const b = e.target.closest('[data-sans]'); if (!b || isG()) return;
  const [id, v] = b.getAttribute('data-sans').split(':');
  if (id === 'pain'){ if (v === 'pick') return openBodyMap(); today[OWNER].pain = []; return showSent('pain', 'no', {parts:[]}); }
  if (id === 'arm'){ today[OWNER].arm = Math.max(today[OWNER].arm, .8); return showSent('arm', 'yes', {value:.8}); }
  today[OWNER][id] = v; showSent(id, v, {});
});

function renderTalk(){
  $('talkAsk').innerHTML = ['condition','pain','arm','meal','med','sleep'].filter(live).map(id => '<button class="btn teal" type="button" data-ask="'+id+'" style="flex-direction:column;min-height:132px;gap:8px;padding:10px">'+askIcon(id)+'<span>'+esc(askText(id))+'</span></button>').join('');
}
/* 답장 버튼: 상대의 대답 영상을 열었을 때 그 아래에 보여요 */
let REPLY_TO = null;
function renderReplyBtns(){
  let h = ['love'].filter(live).map(id => '<button class="btn teal" type="button" data-qreply="'+id+'" style="flex-direction:column;min-height:132px;gap:8px">'+(ITEM[id].custom ? IC.custom(null, 'ic" style="width:44px;height:44px') : IC[REPLY_ICON[id]](null, 'ic" style="width:44px;height:44px'))+'<span>'+esc(ITEM[id].label)+'</span></button>').join('');
  h += '<button class="btn teal voicebtn" type="button" id="voiceBtn" style="flex-direction:column;min-height:132px;gap:4px">'+IC.mic(null, 'ic" style="width:44px;height:44px')+'<span>목소리</span><span class="small" style="font-weight:400;color:#111" id="voiceLb">눌러서 말하기</span></button>';
  h += '<div class="vacts" id="vActs"><button class="btn" type="button" id="vCancel">취소</button><button class="btn primary" type="button" id="vSend">보내기</button></div>';
  $('replyBtns').innerHTML = h;
  setupVoice($('voiceBtn'));
}
/* 묻기는 누르기만 하면 바로 전해져요 (포즈는 대답할 때만) */
document.addEventListener('click', e => { const a = e.target.closest('[data-ask]'); if (a) sendAsk(a.getAttribute('data-ask')); });
function renderToday(p, who, mine){
  if ($(p+'Av')) $(p+'Av').textContent = INIT[who]; $(p+'Title').textContent = NAME[who]+'의 오늘';
  if ($(p+'StampCard')){ $(p+'StampCard').style.display = stamps[who] ? '' : 'none'; $(p+'StampText').textContent = '받은 하트 도장 '+stamps[who]+'개';
  $(p+'Stamps').innerHTML = Array.from({length:Math.min(3, stamps[who])}, () => IC.stamp(null, 'st')).join(''); }
  $(p+'Grid').innerHTML = STATUS.map(id => statCard(who, id)).join('');
  if (mine){
    const r = received[who];
    $('myRecv').innerHTML = r.length ? r.map((x, i) => ({x, i})).reverse().map(({x, i}) => '<div class="recv">'+IC[RECV_ICON[x.type]](null, 'ic')+'<span>'+ga(other(who))+' '+recvLabel(x.type, x)+'</span>'+(x.type === 'voice' ? '<button type="button" data-play="'+i+'">듣기</button>' : '')+'</div>').join('') : '<span class="small">아직 받은 답장이 없어요</span>';
  } else {
  }
}
document.addEventListener('click', e => {
  const b = e.target.closest('[data-reply]'); if (b) startPose(b.getAttribute('data-reply'), 'reply');
  const pl = e.target.closest('[data-play]'); if (pl){ const row = pl.closest('.recv') || pl.closest('.rbig'); playVoice(received[OWNER][+pl.getAttribute('data-play')], row && row.querySelector('svg')); }
});

/* ---------- questions ---------- */
/* 시간표 없음: 할 일 = 상대가 물어본 것 */
function pending(){ return asked[OWNER].map(a => a.id).filter(id => (!isG() || id !== 'pain') && !skipped[id]); }
let curQ = null;
$('startBtn').onclick = () => go('choose');
const SEND_IDS = () => ['condition','pain','arm','meal','med','sleep'].filter(live).concat(MODE === 'ask' ? [] : CUSTOM.filter(live));
const askText = id => id === 'pain' ? '아픈 곳 있어요?' : ITEM[id].q();
const askIcon = id => ITEM[id].custom ? IC.custom(null, 'ic" style="width:48px;height:48px') : IC[id](id === 'pain' ? [] : id === 'arm' ? .7 : 'yes', 'ic" style="width:48px;height:48px');
/* 할머니: 오늘 그 안부에 온 답장을 칸 귀퉁이 스티커로 (하트 / 목소리는 누르면 재생) */
function replyStickers(id){
  const r = received[OWNER], today0 = new Date().toDateString();
  let heart = false, voice = -1;
  r.forEach((x, i) => { if (x.reItem !== id || new Date(x.t || Date.now()).toDateString() !== today0) return; if (x.type === 'love') heart = true; if (x.type === 'voice') voice = i; });
  return (heart ? '<span class="rstk heart" role="button" tabindex="0" aria-label="하트가 왔어요" data-hpop>'+IC.heart(null, 'ic')+'</span>' : '') +
    (voice >= 0 ? '<span class="rstk voice" role="button" tabindex="0" aria-label="목소리 듣기" data-vplay="'+voice+'">'+IC.mic(null, 'ic')+'</span>' : '');
}
function renderChoose(){
  const pt = other(OWNER);
  $('askTab').textContent = NAME[pt]+'에게 묻기';
  if (isG()) MODE = 'send';
  $('modeSeg').style.display = isG() ? 'none' : '';
  document.querySelectorAll('#modeSeg button').forEach(b => b.setAttribute('aria-pressed', b.getAttribute('data-mode') === MODE));
  $('chGrid').innerHTML = SEND_IDS().map(id => {
    const k = (MODE === 'ask' && id === 'condition') ? 'nod' : ITEM[id].poses[0];
    return '<button class="btn teal" type="button" data-pick="'+id+'" style="flex-direction:column;min-height:132px;gap:8px;padding:10px">'+askIcon(id)+'<span>'+(MODE === 'ask' ? esc(askText(id)) : ITEM[id].label)+'</span>'+(isG() && MODE !== 'ask' ? replyStickers(id) : '')+'</button>';
  }).join('');
}
document.addEventListener('click', e => {
  const hp = e.target.closest('[data-hpop]'); if (hp){ e.stopPropagation(); e.preventDefault(); hp.classList.remove('pop'); void hp.offsetWidth; hp.classList.add('pop'); return; }
  const v = e.target.closest('[data-vplay]'); if (v){ e.stopPropagation(); e.preventDefault(); playVoice(received[OWNER][+v.getAttribute('data-vplay')], v.querySelector('svg')); }
}, true);
document.addEventListener('click', e => {
  const m = e.target.closest('[data-mode]'); if (m){ MODE = m.getAttribute('data-mode'); renderChoose(); return; }
  const pk = e.target.closest('[data-pick]'); if (pk){ const id = pk.getAttribute('data-pick'); if (id === 'pain' && MODE !== 'ask'){ poseKind = 'pain'; poseId = 'pain'; return openBodyMap(); } startPose(id, MODE === 'ask' ? 'ask' : (id === 'pain' ? 'pain' : ITEM[id].custom ? 'reply' : 'send')); return; }
  const an = e.target.closest('[data-answer]'); if (an){ const a = asked[OWNER][+an.getAttribute('data-answer')]; if (a.id === 'pain'){ poseKind = 'pain'; poseId = 'pain'; openBodyMap(); } else openQ(a.id); }
});
function openQ(id){
  curQ = id; go('question'); const it = ITEM[id];
  $('qIcon').innerHTML = IC[id](id === 'arm' ? .7 : 'yes', 'ic');
  $('qText').textContent = it.q();
  $('qSub').textContent = it.exercise ? '잘 잔 만큼 팔을 들어 주세요' : '몸짓으로 대답해 주세요';
  $('answerBtn').innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8a2 2 0 0 1 2-2h2l2-2h6l2 2h2a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"></path><circle cx="12" cy="13" r="3.5"></circle></svg>' + '몸짓으로 대답하기';
  $('noBtn').textContent = (it.exercise || id === 'condition') ? '나중에 할게요' : it.no;
  const q = asked[OWNER].map(a => a.id).filter(x => x !== 'pain'), all = q.indexOf(id) === -1 ? [id].concat(q) : q;
  $('qDots').innerHTML = all.map((x, i) => (i ? '<i></i>' : '')+'<span class="'+(x === id ? 'on' : isDone(OWNER, x) ? 'done' : '')+'">'+(i+1)+'</span>').join('');
  speak(it.q());
}
$('speakBtn').style.display = 'none';
$('answerBtn').onclick = () => startPose(curQ, 'check');
$('noBtn').onclick = () => {
  const it = ITEM[curQ];
  if (it.exercise || curQ === 'condition'){ skipped[curQ] = true; go('home'); return; }  /* '나중에 할게요': 대답하지 않고 홈으로 */
  today[OWNER][curQ] = 'no'; showSent(curQ, 'no');
};

/* ---------- pose screen ---------- */
let poseId = null, poseKind = null, armPeak = 0;
function startPose(id, kind){
  poseId = id; poseKind = kind; go('pose');
  const it = ITEM[id], keys = (kind === 'ask' && id === 'condition') ? ['nod'] : it.poses;
  /* 위쪽 글: 전해지는 말(크게) + 포즈 이름(작게). 카드 안에는 글 없음 */
  $('poseName').textContent = keys.length > 1 ? '괜찮아요 / 좀 힘들어요' : capWord(id);
  $('poseGuide').textContent = keys.map(k => POSE[k].name).join(' / ');
  const sayGuide = keys.length > 1 ? '괜찮으면 끄덕끄덕, 힘들면 도리도리 해 주세요' : POSE[keys[0]].guide;
  if (isG() && kind !== 'practice') REC.start(); else REC.cancel();
  if (isG() && kind !== 'practice') setTimeout(() => speak(sayGuide), 300);
  $('poseDemo').className = 'demos' + (keys.length > 1 ? ' two' : '');
  $('poseDemo').innerHTML = keys.map((k, i) => '<div class="demo">'+demoSVG(POSE[k].tpl ? 'custom' : k)+'<span class="cap">'+esc(keys.length > 1 ? (k === 'nod' ? '괜찮아요' : '좀 힘들어요') : capWord(id))+'<small>'+esc(POSE[k].name)+'</small></span>'+'</div>').join('');
  $('holdBar').style.width = '0'; $('fakeBtn').style.visibility = ''; $('resNext').style.display = 'none';
  $('s-pose').classList.remove('ar-on'); STICK = null;
  armPeak = 0;
  $('poseMeter').innerHTML = '';
  $('doneBtn').style.display = 'none';
  $('fakeBtn').textContent = kind === 'ask' ? '카메라 없이 시연하기 (인식된 것으로 보기)' : id === 'arm' ? '카메라 없이 시연하기 (팔 높이 75%)' : keys.length > 1 ? '카메라 없이 시연하기 (끄덕끄덕)' : '카메라 없이 시연하기 (인식된 것으로 보기)';
  $('poseBack').onclick = () => go(kind === 'practice' ? 'settings' : kind === 'ask' ? 'talk' : (kind === 'reply' && !isG()) ? 'their' : (kind === 'send' || kind === 'pain' || kind === 'reply') ? 'choose' : 'question');
  attachCam('poseCam');
  TARGET = {id, kind}; resetHold();
  speak(keys.map(k => POSE[k].name).join(', ') + '. 따라 해 보세요');
}
$('fakeBtn').onclick = () => {
  if (poseKind === 'ask' || poseKind === 'practice') return poseDone();
  if (poseId === 'arm') return finishArm(.75);
  if (poseId === 'condition') return poseDone('yes');
  poseDone();
};
/* 시범 카드 위 글: 이 포즈를 하면 전해지는 말 */
function capWord(id){ const it = ITEM[id]; if (id === 'arm') return '잘 잤어요'; if (id === 'pain') return '아픈 곳 알리기'; if (it.custom || it.reply) return it.label; return it.yes || it.label; }
function finishArm(v){ TARGET = null; today[OWNER].arm = Math.max(today[OWNER].arm, v); showSent('arm', 'yes', {value:v}); }
function poseDone(val){
  TARGET = null;
  if (poseKind === 'ask') return sendAsk(poseId);
  if (poseKind === 'practice'){ $('holdText').textContent = '잘 하셨어요! 알아봤어요'; $('holdBar').style.width = '100%'; setTimeout(() => go('settings'), 1400); return; }
  if (poseId === 'pain'){ if (isG()){ REC.pain = null; REC.mark('pain', null, {}, ''); } return openBodyMap(); }
  if (ITEM[poseId].custom){ deliver({type:'custom', text:ITEM[poseId].label, from:OWNER}); return showSent(poseId, 'reply'); }
  if (ITEM[poseId].reply){ if (poseId === 'love'){ stamps[other(OWNER)]++; SYNC.stamp(other(OWNER)); } deliver({type:poseId, from:OWNER}); return showSent(poseId, 'reply'); }
  today[OWNER][poseId] = poseId === 'condition' ? (val || 'yes') : 'yes';
  showSent(poseId, today[OWNER][poseId]);
}

/* ---------- body map ---------- */
const BM = {sel:[], opened:0, last:0, timer:null, closing:false};
function openBodyMap(){
  go('pain'); BM.sel = []; BM.closing = false; clearInterval(BM.timer);
  $('bodyMap').innerHTML = bodySVG([], 'front', true) + bodySVG([], 'back', true);
  bmSync();
}
/* 고른 곳이 없으면 '아픈 곳을 눌러 주세요', 하나라도 고르면 '완료' */
function bmSync(){
  $('bodyMap').querySelectorAll('.bp').forEach(p => { const on = BM.sel.indexOf(p.getAttribute('data-part')) !== -1; p.classList.toggle('on', on); p.setAttribute('aria-pressed', on); });
  const any = BM.sel.length > 0;
  $('bmHint').style.display = any ? 'none' : ''; $('bmDone').style.display = any ? '' : 'none';
}
function bmToggle(part){ if (BM.closing) return; const i = BM.sel.indexOf(part); if (i === -1) BM.sel.push(part); else BM.sel.splice(i, 1); bmSync(); }
$('bodyMap').addEventListener('click', e => { const p = e.target.closest('.bp'); if (p) bmToggle(p.getAttribute('data-part')); });
$('bodyMap').addEventListener('keydown', e => { const p = e.target.closest('.bp'); if (p && (e.key === 'Enter' || e.key === ' ')){ e.preventDefault(); bmToggle(p.getAttribute('data-part')); } });
$('bmDone').onclick = () => { if (!BM.sel.length) return; BM.closing = true; today[OWNER].pain = BM.sel.slice(); showSent('pain', 'yes', {parts:BM.sel.slice()}); };
/* 아픈 곳이 없으면: 몸 그림에서 바로 '안 아파요'로 대답 */
$('bmNone').onclick = () => { if (BM.closing) return; BM.closing = true; BM.sel = []; REC.cancel(); REC.pain = null; today[OWNER].pain = []; showSent('pain', 'no', {parts:[]}); };
$('bmCancel').onclick = () => { BM.sel = []; REC.cancel(); REC.pain = null; go('home'); };

/* ---------- sent ---------- */
function deliver(ev){ if (REPLY_TO && ITEM[ev.type] && ITEM[ev.type].reply){ ev.re = REPLY_TO.text; ev.reItem = REPLY_TO.item; REPLY_TO = null; } received[other(OWNER)].push(ev); SYNC.event(ev); }
function sendAsk(id){
  const pt = other(OWNER);
  if (!asked[pt].some(a => a.id === id)) asked[pt].push({id, from:OWNER});
  SYNC.ask(pt, id);
  showSent(id, 'ask', {ask:true});
}
function showSent(id, v, extra){
  extra = extra || {};
  const fromPose = cur === 'pose';
  const pt = other(OWNER), it = ITEM[id];
  let icon = '', sub = '', mirrorIc = '', mirrorTx = '', title = NAME[pt]+'에게 전했어요', badge = false; /* 완료 아이콘에 체크 표시 없음 */
  if (extra.ask){
    badge = false; title = NAME[pt]+'에게 물어봤어요'; icon = '<span class="grow" style="display:flex">'+askIcon(id).replace('ic" style="width:48px;height:48px','big')+'</span>'; sub = '"'+askText(id)+'"'; mirrorIc = askIcon(id); mirrorTx = NAME[pt]+' 화면에 질문이 떴어요 · '+askText(id);
  } else if (it.reply){
    badge = false;
    if (it.custom){ icon = '<span class="grow" style="display:flex">'+IC.custom(null, 'big')+'</span>'; sub = '"'+it.label+'"'; mirrorIc = IC.custom(null, 'ic'); mirrorTx = NAME[pt]+' 화면에 "'+it.label+'"가 떴어요'; }
    if (id === 'love'){ icon = '<span class="fx-flyaway" style="display:flex">'+IC.heart(null, 'big')+'</span>'; sub = '하트가 떠올라 날아가요'; mirrorIc = '<span class="fx-stamp" style="display:flex">'+IC.stamp(null, 'ic')+'</span>'; mirrorTx = NAME[pt]+' 화면에서 하트가 날아와 도장으로 찍혀요'; }
    if (id === 'greet'){ const g = greetWord(); icon = '<span class="fx-wave" style="display:flex">'+IC.wave(null, 'big')+'</span>'; sub = '"'+g+'"'; mirrorIc = '<span class="fx-wave" style="display:flex">'+IC.wave(null, 'ic')+'</span>'; mirrorTx = NAME[pt]+' 화면에도 손이 흔들려요 · '+g; }
    if (id === 'voice'){ icon = IC.mic(null, 'big'); sub = '목소리가 그대로 재생돼요'; mirrorIc = '<span class="rise" style="display:flex">'+IC.mic(null, 'ic')+'</span>'; mirrorTx = NAME[pt]+' 화면에서 목소리가 재생돼요'; }
  } else if (id === 'pain'){
    icon = IC.pain(extra.parts, 'big'); badge = false; sub = painText(extra.parts) || '안 아파요'; mirrorIc = IC.pain(extra.parts, 'ic'); mirrorTx = '"'+painText(extra.parts)+'"';
  } else if (id === 'arm'){
    icon = IC.arm(extra.value, 'big'); sub = '잘 잤어요'; mirrorIc = IC.arm(extra.value, 'ic'); mirrorTx = NAME[pt]+' 화면에도 막대가 차올라요';
  } else {
    icon = '<span class="grow" style="display:flex">'+IC[id](v, 'big')+'</span>';
    let word = id === 'condition' ? (v === 'yes' ? '괜찮아요' : '좀 힘들어요') : (v === 'yes' ? it.yes : it.no);
    sub = word; mirrorIc = IC[id](v, 'ic'); mirrorTx = '"'+word+'"' + (v === 'yes' && id !== 'condition' ? ' ✓' : '');
  }
  if (!it.reply && !extra.ask){ asked[OWNER] = asked[OWNER].filter(a => a.id !== id); SYNC.answered(id); SYNC.saveToday(id); }
  if (!isG() && !it.reply && !extra.ask) deliver({type:'status', item:id, text:sub});
  if (fromPose && isG() && !extra.ask) REC.mark(id, v, extra, sub);
  if (id === 'pain' && isG() && !extra.ask) sendPainClip(sub);
  const sleepNow = id === 'sleep' && v === 'yes';
  const finish = () => {
    const n = $('night'); n.style.transition = 'none'; n.classList.remove('on'); void n.offsetWidth; n.style.transition = '';
    go('sent');
    $('sentTitle').textContent = title;
    setNext(id, it, extra, pt);
    speak(title);
  };
  if (!fromPose) return finish();
  /* 카메라 화면에서 바로 아이콘이 뜸 */
  const box = $('poseCam'), r = document.createElement('div'); r.className = 'result ar';
  /* 스노우 스티커처럼: 카메라가 크게 바뀌고, 아이콘이 머리 위에 붙어서 얼굴을 따라다님 */
  $('s-pose').classList.add('ar-on');
  let pos = 'left:50%;top:30%';
  const f = CAM.lastHead && performance.now() - CAM.lastHead.t < 1500 ? CAM.lastHead : null;
  if (f) pos = 'left:'+f.x.toFixed(1)+'%;top:'+f.y.toFixed(1)+'%';
  r.innerHTML = '<div class="sticker" id="arSticker" style="'+pos+'"><div class="res-ic">'+icon+(badge ? '<span class="badge">'+IC.check()+'</span>' : '')+'</div></div>'+
    '<div class="res-pill"><span class="res-t">'+esc(sub)+'</span></div>';
  box.querySelectorAll('.camtxt').forEach(t => t.style.visibility = 'hidden');
  box.appendChild(r);
  $('holdText').textContent = ''; $('holdBar').style.width = '100%';
  $('fakeBtn').style.visibility = 'hidden'; $('doneBtn').style.display = 'none';
  speak(sub);
  if (sleepNow){
    const n = document.createElement('div'); n.className = 'camnight';
    r.insertBefore(n, r.firstChild); setTimeout(() => n.classList.add('on'), 600);
  }
  const nx = $('resNext'); nx.style.display = ''; nx.onclick = finish;
  STICK = {x:f ? f.x : 50, y:f ? f.y : 30, s:f ? f.s : 1};
  setTimeout(() => box.scrollIntoView({block:'start', behavior:'smooth'}), 60);
}
function setNext(id, it, extra, pt){
  const nb = $('nextBtn'), p = pending();
  if (extra.ask){ nb.textContent = '다른 것 묻기'; nb.onclick = () => go('talk'); }
  else if (p.length && !it.reply && !isG()){ nb.textContent = '다음 질문 대답하기'; nb.onclick = () => go('their'); }
  else if (p.length && !it.reply){ nb.textContent = '다음 질문 대답하기'; nb.onclick = () => openQ(p[0]); }
  else { nb.textContent = '홈으로'; nb.onclick = () => go('home'); }
  const hb = document.querySelector('#s-sent .btn[data-go=home]'); if (hb) hb.style.display = nb.textContent === '홈으로' ? 'none' : '';
}
$('night').onclick = () => $('night').classList.remove('on');
$('night').querySelector('span').textContent = '잘 자요 · 눌러서 닫기';
function greetWord(){ const h = hourNow(); return h >= 5 && h < 11 ? '좋은 아침이에요' : (h >= 20 || h < 5) ? '잘 자요' : '안녕하세요'; }

/* ---------- voice : 말소리 크기만큼 아이콘이 들썩임 ---------- */
const V = {stream:null, rec:null, chunks:[], ctx:null, recording:false, raf:0};
function actx(){ if (!V.ctx){ const AC = window.AudioContext || window.webkitAudioContext; V.ctx = new AC(); } if (V.ctx.state === 'suspended') V.ctx.resume(); return V.ctx; }
function bounce(el, analyser, stopIf){
  const data = new Uint8Array(analyser.fftSize);
  const tick = () => {
    if (stopIf()){ el.style.transform = ''; return; }
    analyser.getByteTimeDomainData(data);
    let sum = 0; for (let i = 0; i < data.length; i++){ const v = (data[i] - 128)/128; sum += v*v; }
    const lv = Math.min(1, Math.sqrt(sum/data.length)*5);
    el.style.transform = 'translateY('+(-lv*16).toFixed(1)+'px) scale('+(1 + lv*.45).toFixed(2)+')';
    requestAnimationFrame(tick);
  };
  el.style.transition = 'transform .06s linear'; tick();
}
function setupVoice(btn){
  /* 마이크를 누르면 듣기 시작 → [보내기]를 눌러야 보내져요, [취소]는 버려요 */
  const ic = () => btn.querySelector('svg');
  const ui = on => { btn.classList.toggle('rec', on); $('voiceLb').textContent = on ? '말하면 녹음돼요' : '눌러서 말하기'; $('vActs').classList.toggle('on', on); $('clipClose').style.display = on ? 'none' : ''; };
  let noMic = false;
  btn.onclick = async () => {
    if (V.recording) return; try { actx(); } catch(err){}
    noMic = false;
    try {
      if (!V.stream) V.stream = await navigator.mediaDevices.getUserMedia({audio:true});
      V.chunks = []; V.rec = new MediaRecorder(V.stream); V.send = false;
      V.rec.ondataavailable = ev => { if (ev.data.size) V.chunks.push(ev.data); };
      V.rec.onstop = () => { if (!V.send) return; closeClip(true); deliver({type:'voice', blob:new Blob(V.chunks), from:OWNER}); showSent('voice', 'reply'); };
      V.rec.start();
      try { const an = actx().createAnalyser(); an.fftSize = 512; actx().createMediaStreamSource(V.stream).connect(an); bounce(ic(), an, () => !V.recording); } catch(err){}
    } catch(err){ noMic = true; }   /* 마이크가 없으면(시연) 보내기만 */
    V.recording = true; ui(true);
  };
  const stop = send => { if (!V.recording) return; V.recording = false; V.send = send; ui(false);
    if (noMic){ if (send){ closeClip(true); deliver({type:'voice', blob:null, from:OWNER}); showSent('voice', 'reply'); } return; }
    try { V.rec.stop(); } catch(err){} };
  $('vSend').onclick = () => stop(true);
  $('vCancel').onclick = () => stop(false);
  V.cancel = () => stop(false);
}
async function playVoice(x, el){
  if (x && x.blob){
    try {
      const buf = await actx().decodeAudioData(await x.blob.arrayBuffer());
      const src = actx().createBufferSource(), an = actx().createAnalyser(); an.fftSize = 512;
      src.buffer = buf; src.connect(an); an.connect(actx().destination);
      let ended = false; src.onended = () => { ended = true; };
      if (el) bounce(el, an, () => ended);
      src.start(); return;
    } catch(e){}
  }
  /* 녹음이 없으면(시연) 들썩임 흉내만 (소리 없음) */
  if (el){ el.classList.add('vbounce'); setTimeout(() => el.classList.remove('vbounce'), 2200); }
  speak('오늘도 잘했어요!');
}

/* ---------- week ---------- */
/* 기록: 7일씩 넘겨 보기. 저장된 기록(Firebase)을 날짜별로 불러옴. 오늘은 실시간 */
let weekOff = 0;
const DAYS = {};   /* 날짜 → 할머니 기록 (null = 기록 없음, undefined = 불러오는 중) */
const keyOf = d => d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');
function weekDays(off){
  const now = new Date(), out = [];
  for (let i = 6; i >= 0; i--){ const d = new Date(now); d.setDate(now.getDate() - i + off*7); out.push(d); }
  return out;
}
function dayData(d){
  const k = keyOf(d);
  if (k === dayKey()) return today.grandma;
  if (SYNC.on) return DAYS[k];
  /* 연결 안 됐을 때(시연): 이번 주만 예시 */
  if (weekOff === 0){ const w = week.find(x => keyOf(x.date) === k); return w && w.sample ? w.data.grandma : null; }
  return null;
}
function loadWeek(off){
  if (!SYNC.on) return;
  weekDays(off).forEach(d => {
    const k = keyOf(d); if (k === dayKey()) return; if (k in DAYS) return;
    DAYS[k] = undefined;
    if (!isG() && !(k in CIDX)) SYNC.db.ref('rooms/'+SYNC.room+'/clipIdx/A/'+k).get().then(sn => { CIDX[k] = Object.assign(CIDX[k] || {}, sn.val() || {}); if (cur === 'week') renderWeek(); }).catch(() => {});
    SYNC.db.ref('rooms/'+SYNC.room+'/days/'+k+'/A').get()
      .then(sn => { DAYS[k] = sn.exists() ? norm(sn.val()) : null; if (cur === 'week') renderWeek(); })
      .catch(() => { DAYS[k] = null; if (cur === 'week') renderWeek(); });
  });
}
function renderWeek(){
  loadWeek(weekOff);
  const ds = weekDays(weekOff), f = d => (d.getMonth()+1)+'월 '+d.getDate()+'일';
  const g = d => (d.getMonth()+1)+'.'+d.getDate();
  $('weekRange').innerHTML = '<span class="wk-sub">'+(weekOff === 0 ? '이번 주' : weekOff === -1 ? '지난주' : (-weekOff)+'주 전')+'</span>';
  $('nextWeek').disabled = weekOff >= 0;
  $('tabs').innerHTML = ds.map((d, i) => { const v = dayData(d); return '<button class="tab'+(v === null ? ' empty' : '')+'" type="button" role="tab" aria-selected="'+(i === selDay)+'" data-day="'+i+'"><b>'+WD[d.getDay()]+'</b><span>'+d.getDate()+'</span></button>'; }).join('');
  const d = ds[selDay], v = dayData(d), isToday = keyOf(d) === dayKey();
  const dk = keyOf(d), cx = isG() ? {} : (isToday ? CLIPTXT.grandma : (CIDX[dk] || {}));
  const chip = id => withClip(id, chip0(id));
  const withClip = (id, html) => id === 'pain' || !html || !(id in cx) || (isToday && !CLIPS.grandma[id]) ? html : html.replace('<span class="chip2', '<span data-wclip="'+dk+':'+id+'" class="chip2 hasclip').replace(/(<span[^>]*>)/, '$1<span class="cplay"><svg viewBox="0 0 24 24" fill="#fff" aria-hidden="true"><path d="M7 4l14 8-14 8z"/></svg></span>');
  const chip0 = id => { const x = v[id], it = ITEM[id];
    if (id === 'pain'){ if (!(x && x.length)) return ''; WPAIN[dk] = x; return '<span class="chip2 alert'+(isG() ? '' : ' hasclip')+'" style="grid-column:1/-1"'+(isG() ? '' : ' data-wpain="'+dk+'"')+'>'+(isG() ? '' : '<span class="cplay"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6" fill="none" stroke="#fff" stroke-width="2.6"/><path d="M15 15l5 5" stroke="#fff" stroke-width="2.6" stroke-linecap="round"/></svg></span>')+IC.pain(x, 'ic')+painText(x)+'</span>'; }
    if (id === 'arm') return x > 0 ? '<span class="chip2">'+IC.arm(x, 'ic')+'잘 잤어요</span>' : '<span class="chip2 wait">'+IC.arm(0, 'ic')+it.label+' 아직</span>';
    if (!x) return '<span class="chip2 wait">'+IC[id](null, 'ic')+it.label+' 아직</span>';
    return '<span class="chip2">'+IC[id](x, 'ic')+(x === 'yes' ? (id === 'condition' ? '괜찮아요' : it.label+' ✓') : (id === 'condition' ? '힘들어요' : it.label+' 아직'))+'</span>'; };
  const body = v === undefined ? '<span class="norec">불러오는 중…</span>'
    : v === null ? '<span class="norec">이날은 기록이 없어요</span>'
    : '<div style="display:flex;flex-direction:column;gap:8px"><div class="chips">'+STATUS.map(chip).join('')+'</div></div>';
  const tag = (!isToday && !SYNC.on && weekOff === 0 && v) ? '예시' : '';
  $('dayCard').innerHTML = '<div class="row" style="justify-content:space-between"><span style="font-size:28px;font-weight:700">'+f(d)+' '+WD[d.getDay()]+'요일</span><span class="small">'+tag+'</span></div>'+body;
}
document.addEventListener('click', e => { const b = e.target.closest('[data-day]'); if (b){ selDay = +b.getAttribute('data-day'); renderWeek(); } });
document.addEventListener('click', async e => {
  const c = e.target.closest('[data-wclip]'); if (!c || isG()) return;
  const [k, id] = c.getAttribute('data-wclip').split(':');
  if (k === dayKey() && CLIPS.grandma[id]) return openClip(CLIPS.grandma[id], CLIPTXT.grandma[id] || ITEM[id].label, CLIPTXT.grandma[id], id, true);
  const v = await getClip('A', k, id); if (v && v.frames) openClip(v.frames, v.text || ITEM[id].label, v.text, id, true);
});
function moveDay(d){
  if (selDay + d < 0){ weekOff--; selDay = 6; }
  else if (selDay + d > 6){ if (weekOff >= 0) return; weekOff++; selDay = 0; }
  else selDay += d;
  renderWeek();
}

$('prevWeek').onclick = () => { weekOff--; renderWeek(); };
$('nextWeek').onclick = () => { if (weekOff < 0){ weekOff++; if (weekOff === 0) selDay = Math.min(selDay, 6); renderWeek(); } };

/* ---------- settings ---------- */
const ITEM_ORDER = ['condition','pain','arm','meal','med','sleep'];  /* 하트·인사는 이제 포즈가 아니라 버튼 답장이라 설정에서 뺐어요 */
const itemIcon = id => ITEM[id].custom ? IC.custom(null, 'ic') : ITEM[id].reply ? IC[REPLY_ICON[id]](null, 'ic') : IC[id](id === 'pain' ? ['얼굴'] : id === 'arm' ? .7 : 'yes', 'ic');
function renderSettings(){
  const ids = ITEM_ORDER.concat(CUSTOM).filter(live);
  $('poseList').innerHTML = ids.map(id => {
    const it = ITEM[id];
    const noPose = id === 'pain';  /* 아픈 곳은 포즈 없이 몸 그림으로 바로 */
    const poses = noPose ? '' : it.poses.map(k => (it.poses.length > 1 ? '<span class="small pdesc">'+(k === 'nod' ? '괜찮아요' : '좀 힘들어요')+'</span>' : '')+
      '<label class="sr" for="nm-'+k+'">포즈 이름</label><input type="text" id="nm-'+k+'" data-name="'+k+'" value="'+esc(POSE[k].name)+'">').join('');
    return '<div class="prow"><div class="head">'+itemIcon(id)+'<span style="display:flex;flex-direction:column"><span class="label">'+esc(it.label)+(it.custom ? ' <span class="tag ok">추가한 포즈</span>' : '')+'</span><span class="small">'+esc(noPose ? '누르면 몸 그림이 바로 열려요' : it.custom ? NAME[other(OWNER)]+' 화면에 "'+it.label+'"가 떠요' : (it.poses[0] === 'cheek' ? '두 손 모아, 혹은 한 손 볼에 대기' : POSE[it.poses[0]].guide))+  /* 설정에서만 한 손도 된다고 알려요 */'</span></span></div>'+poses+
      '<div class="acts"'+(noPose ? ' style="grid-template-columns:1fr"' : '')+'>'+(noPose ? '' : '<button class="btn" type="button" data-try="'+id+'">수정</button>')+'<button class="btn del" type="button" data-del="'+id+'">삭제</button></div></div>';
  }).join('') +
  /* 포즈 추가는 할머니가 헷갈리지 않게 뺐어요 */
  (Object.keys(HIDDEN).some(k => HIDDEN[k] && ITEM[k] && !ITEM[k].custom) ? '<div class="prow"><span class="label">삭제한 기본 포즈</span><div style="display:flex;flex-wrap:wrap;gap:8px">'+ITEM_ORDER.filter(k => HIDDEN[k]).map(k => '<button class="btn" type="button" data-restore="'+k+'" style="min-height:60px;font-size:20px">'+itemIcon(k)+esc(ITEM[k].label)+' 되돌리기</button>').join('')+'</div></div>' : '');
  if ($('syncState')) $('syncState').textContent = SYNC.on ? (SYNC.connected ? '연결됨' : '연결 중…')+(SYNC.partnerOnline ? ' · '+NAME[other(OWNER)]+'도 접속 중' : '') : '연결 안 됨 (인터넷을 확인해 주세요)';
  document.querySelectorAll('#ownerSeg button').forEach(b => b.setAttribute('aria-pressed', b.getAttribute('data-owner') === OWNER));
}
let CUSTOM_N = 0;
function addPose(){
  const name = $('addName').value.trim(), cls = '';  /* 추가한 포즈는 티처블 머신에서 포즈 이름과 같은 클래스 이름으로 학습해 두면 인식돼요 */
  if (!name){ $('addName').focus(); $('addName').placeholder = '이름을 먼저 적어 주세요'; return; }
  const id = 'c'+(++CUSTOM_N);
  POSE[id] = {name, guide:'정해 둔 몸짓을 해요', rec:true, cls:cls || name, tpl:true};
  ITEM[id] = {label:name, poses:[id], reply:true, custom:true};
  CUSTOM.push(id); renderSettings();
}
document.addEventListener('input', e => {
  const k = e.target.getAttribute && e.target.getAttribute('data-name');
  if (k){ POSE[k].name = e.target.value || POSE[k].name; if (ITEM[k] && ITEM[k].custom) ITEM[k].label = POSE[k].name; }
  const c = e.target.getAttribute && e.target.getAttribute('data-cls'); if (c){ POSE[c].cls = e.target.value.trim(); const tag = e.target.closest('.cls').querySelector('.tag'); if (tag) tag.outerHTML = clsTag(c); }
});
function clsTag(k){
  const labels = window.P5CAM ? P5CAM.labels : [];
  if (labels.indexOf(POSE[k].cls) !== -1) return '<span class="tag ok">모델에 있음</span>';
  return RULES[k] ? '<span class="tag no">없음 · 기본 인식</span>' : '<span class="tag no">없음 · 시연 버튼</span>';
}
document.addEventListener('click', e => {
  const t = e.target.closest('[data-try]'); if (t){ startPose(t.getAttribute('data-try'), 'practice'); return; }
  const dl = e.target.closest('[data-del]'); if (dl){ HIDDEN[dl.getAttribute('data-del')] = true; renderSettings(); return; }
  const rs = e.target.closest('[data-restore]'); if (rs){ delete HIDDEN[rs.getAttribute('data-restore')]; renderSettings(); return; }
  if (e.target.closest('#addPose')){ addPose(); return; }
  const o = e.target.closest('[data-owner]'); if (o){ OWNER = o.getAttribute('data-owner'); renderSettings(); return; }
  const tm = e.target.closest('[data-time]'); if (tm){ DEMO_TIME = tm.getAttribute('data-time'); for (const k in skipped) delete skipped[k]; renderSettings(); }
});

/* ---------- 카메라 + 포즈 인식 (p5.js + 티처블 머신, sketch.js 아래쪽) ---------- */
let TARGET = null;
const CAM = {lastFace:null, get running(){ return !!window.P5CAM && P5CAM.state === 'ready'; }};
const CAM_MSG = {
  off:'카메라를 켜는 중…', starting:'카메라를 켜는 중…', loading:'티처블 머신 모델을 불러오는 중…',
  asking:'주소창 옆에 뜬 창에서 카메라 "허용"을 눌러 주세요',
  denied:'카메라가 막혀 있어요. 주소창 왼쪽 아이콘을 눌러 카메라를 "허용"으로 바꾸고 새로고침해 주세요.',
  busy:'다른 앱이나 탭이 카메라를 쓰고 있어요. 그 창을 닫고 새로고침해 주세요.',
  'failed-lib':'p5.js를 불러오지 못했어요. 인터넷 연결을 확인하고 새로고침해 주세요.',
  'failed-cam':'카메라를 쓸 수 없어요. move.html을 Chrome에서 열어 주세요.',
  'failed-model':'모델을 불러오지 못했어요. 포즈 설정에서 모델 주소와 인터넷 연결을 확인해 주세요.'
};
function attachCam(boxId){
  const box = $(boxId); box.innerHTML = '';
  if (window.P5CAM) P5CAM.attach(box);
  ['tl','tr','bl','br'].forEach(c => { const d = document.createElement('div'); d.className = 'corner '+c; box.appendChild(d); });
  const txt = document.createElement('div'); txt.className = 'camtxt'; box.appendChild(txt);
  camState();
}
function camState(){
  const st = window.P5CAM ? P5CAM.state : 'failed-cam', ready = st === 'ready';
  document.querySelectorAll('.cam .camtxt').forEach(t => { t.style.display = ready ? 'none' : ''; t.textContent = CAM_MSG[st] || ''; });
  document.querySelectorAll('.cam .chip').forEach(c => { c.style.display = ready ? '' : 'none'; });
  if (cur === 'pose' && TARGET) $('holdText').textContent = ready ? '따라 해 보세요' : CAM_MSG[st];
  const ms = $('modelState');
  if (ms) ms.textContent = ready ? '불러왔어요 · 클래스: '+(P5CAM.labels.join(', ') || '없음') : (CAM_MSG[st] || '아직 불러오지 않았어요');
  if (cur === 'settings' && ready) document.querySelectorAll('[data-cls]').forEach(inp => { const tag = inp.closest('.cls').querySelector('.tag'); if (tag) tag.outerHTML = clsTag(inp.getAttribute('data-cls')); });
}

/* 클래스 인식: 같은 클래스가 HOLD_FRAMES 프레임 이어지면 인정 (수업 코드와 같은 방식) */
let LAB = {label:'ready', run:0};
const hasClass = k => !!window.P5CAM && P5CAM.labels.indexOf(POSE[k].cls) !== -1;
const isClass = k => hasClass(k) && LAB.label === POSE[k].cls && LAB.run >= (window.HOLD_FRAMES || 8);

/* 몸 관절(PoseNet 17개) 좌표로 하는 기본 인식: 모델에 그 클래스가 없을 때 사용 */
function body(pose){
  const g = n => { const k = pose && pose.keypoints.find(p => p.part === n); return k && k.score > .3 ? k.position : null; };
  const B = {nose:g('nose'), le:g('leftEye'), re:g('rightEye'), ls:g('leftShoulder'), rs:g('rightShoulder'), lel:g('leftElbow'), rel:g('rightElbow'), lw:g('leftWrist'), rw:g('rightWrist')};
  const g2 = n => { const k = pose && pose.keypoints.find(p => p.part === n); return k && k.score > .15 ? k.position : null; };
  B.lw2 = g2('leftWrist'); B.rw2 = g2('rightWrist'); B.nose2 = g2('nose'); B.le2 = g2('leftEye'); B.re2 = g2('rightEye');
  B.lea = g('leftEar'); B.rea = g('rightEar');
  B.sw = B.ls && B.rs ? Math.hypot(B.ls.x - B.rs.x, B.ls.y - B.rs.y) : 0;
  B.sy = B.sw ? (B.ls.y + B.rs.y)/2 : 0;
  /* 어깨가 안 보이면 두 눈 사이 거리로 크기를 잡아요 (어깨너비 ≈ 눈 사이 × 5.5) */
  B.eyeD = B.le && B.re ? Math.hypot(B.le.x - B.re.x, B.le.y - B.re.y) : 0;
  B.sc = B.sw || B.eyeD*5.5;
  B.face = B.nose || (B.le && B.re ? {x:(B.le.x + B.re.x)/2, y:(B.le.y + B.re.y)/2 + B.eyeD*.6} : null);
  return B;
}
const dd = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const RULES = {
  /* 머리에 손: 어느 손이든 머리 위·옆에 올리면 (손목이 안 잡히면 들린 팔꿈치로) */
  head: B => {
    if (!B.sw) return false;
    const hc = B.nose || (B.le && B.re ? {x:(B.le.x + B.re.x)/2, y:(B.le.y + B.re.y)/2} : {x:(B.ls.x + B.rs.x)/2, y:B.sy - .8*B.sw});
    const wOk = w => w && w.y < hc.y + .15*B.sw && Math.abs(w.x - hc.x) < 1.2*B.sw;
    const eOk = (e, w) => e && e.y < B.sy - .2*B.sw && Math.abs(e.x - hc.x) < 1.7*B.sw && (!w || w.y < B.sy);
    return wOk(B.lw || B.lw2) || wOk(B.rw || B.rw2) || eOk(B.lel, B.lw || B.lw2) || eOk(B.rel, B.rw || B.rw2);
  },
  /* 잘게요(볼에 대기): 한 손이든 두 손이든 볼 옆(얼굴 높이·얼굴 근처)에 대고 있으면 돼요. 4초 유지해야 인식 */
  cheek: B => {
    if (!(B.face && B.sc)) return false;
    const near = w => w && w.y > B.face.y - .7*B.sc && w.y < B.face.y + 1.0*B.sc && Math.abs(w.x - B.face.x) < 1.3*B.sc;
    return near(B.lw || B.lw2) || near(B.rw || B.rw2);
  },
  chest: B => !!(B.sw && B.lw && B.rw) && [B.lw, B.rw].every(w => w.y > B.sy && w.y < B.sy + 1.3*B.sw && w.x > Math.min(B.ls.x, B.rs.x) - .1*B.sw && w.x < Math.max(B.ls.x, B.rs.x) + .1*B.sw) && dd(B.lw, B.rw) < .35*B.sw,
  /* 양손 모아 내밀기(몸 점): 두 손목이 가슴 높이에서 가깝고, 팔꿈치가 손목보다 바깥으로 벌어짐(보이면) */
  circle: B => {
    const lw = B.lw || B.lw2, rw = B.rw || B.rw2;
    if (!(B.sw && lw && rw)) return false;
    const inBand = w => w.y > B.sy - .2*B.sw && w.y < B.sy + 1.7*B.sw;
    const wd = dd(lw, rw);
    if (!(inBand(lw) && inBand(rw) && wd < 1.05*B.sw)) return false;
    if (B.lel && B.rel) return dd(B.lel, B.rel) > wd + .25*B.sw;
    return true;
  },
  /* OK 사인: 손가락은 못 보니까 '한 손만 얼굴 옆으로 든 자세'로 알아봄 */
  ok: B => {
    if (!(B.nose && B.sw)) return false;
    const eyeY = Math.min((B.le || B.nose).y, (B.re || B.nose).y);
    const up = w => w && w.y > eyeY - .35*B.sw && w.y < B.sy - .05*B.sw && Math.abs(w.x - B.nose.x) > .25*B.sw && Math.abs(w.x - B.nose.x) < 1.3*B.sw;
    const down = w => !w || w.y > B.sy;
    return (up(B.lw) && down(B.rw)) || (up(B.rw) && down(B.lw));
  },
  arm: true, nod: true, shake: true, wave: true
};
function armRatio(B){
  if (!B.nose || !B.sw) return 0; const top = B.nose.y - .9*B.sw; let r = 0;
  [[B.ls, B.lw], [B.rs, B.rw]].forEach(([s, w]) => { if (s && w) r = Math.max(r, (s.y - w.y)/Math.max(1, s.y - top)); });
  return Math.max(0, Math.min(1, r));
}
function reversals(vals, thr){
  if (vals.length < 3) return 0; let lo = vals[0], hi = vals[0], e = vals[0], dir = 0, n = 0;
  for (let i = 1; i < vals.length; i++){ const v = vals[i];
    if (dir === 0){ lo = Math.min(lo, v); hi = Math.max(hi, v); if (v - lo > thr){ dir = 1; e = v; } else if (hi - v > thr){ dir = -1; e = v; } }
    else if (dir === 1){ if (v > e) e = v; else if (e - v > thr){ dir = -1; n++; e = v; } }
    else { if (v < e) e = v; else if (v - e > thr){ dir = 1; n++; e = v; } } }
  return n;
}
let HOLD = {start:0}, NOSE = [], WAVE = [[],[]], GHEAD = 0, ARMED = true;
function resetHold(){ HOLD = {start:0}; NOSE = []; WAVE = [[],[]]; HWAVE = []; ARMED = true; NOD_LAST = 0; NOD_RESET_T = 0; }
const HOLD_MS = {head:4000, circle:900, cheek:4000, chest:1500, ok:1500};  /* 잘게요는 4초 */

/* sketch.js 가 매 예측마다 부르는 함수 */
/* ---------- 손 인식 결과로 판단하는 규칙 (손만 보여도) ----------
   손가락 점 번호: 0 손목, 4 엄지 끝, 8 검지 끝, 9 중지 뿌리, 10/12 중지 마디/끝, 14/16 약지, 18/20 새끼 */
function handInfo(list){
  return list.map(lm => ({lm, c:{x:(lm[0].x + lm[9].x)/2, y:(lm[0].y + lm[9].y)/2}, size:Math.max(4, dd(lm[0], lm[9]))}));
}
const avgSize = H => H.reduce((a, h) => a + h.size, 0)/H.length;
/* 손바닥·손등이 보이면 손이 넓게 보여요 (손날이면 좁아요) */
const flatHand = h => dd(h.lm[5], h.lm[17]) > .5*h.size;
/* 손등이 카메라를 보나: 새끼 뿌리(17)가 검지 뿌리(5)보다 다른 손 쪽에 있으면 손등 (손바닥을 내 쪽으로 들면 엄지가 바깥) */
const backOut = (h, o) => (h.lm[17].x - h.lm[5].x)*Math.sign(o.c.x - h.c.x) > 0;
const HRULES = {
  /* 양손 모아 내밀기: 두 손이 서로 가까이, 얼굴보다 아래, 그리고 손등이 카메라를 봐야 해요.
     - 손날을 보이면 검지 뿌리(5)~새끼 뿌리(17)가 겹쳐 좁아 보여서 빼요
     - 손등이 카메라를 보게 나란히 모으면 새끼 쪽이 서로 마주 보고(안쪽) 엄지·검지가 바깥, 손바닥이 보이면 그 반대예요 */
  circle: (H, B) => H.length >= 2 && dd(H[0].c, H[1].c) < 2.8*avgSize(H) && (!B.face || (H[0].c.y > B.face.y + 1.2*H[0].size && H[1].c.y > B.face.y + 1.2*H[1].size)) && H.every(flatHand) && backOut(H[0], H[1]) && backOut(H[1], H[0]),
  /* OK·O: 엄지 끝과 검지 끝이 닿아 동그라미를 만들면 돼요.
     - OK: 나머지 손가락이 펴져 있어도 되고
     - O: 나머지 손가락도 함께 접혀 있어도 돼요
     다만 주먹(검지 끝이 손바닥 안으로 말려 들어감)은 빼요 */
  ok: H => H.some(h => { const L = h.lm, ext = (t, p) => dd(L[t], L[0]) > dd(L[p], L[0])*1.1;
    if (dd(L[4], L[8]) >= .45*h.size) return false;
    const others = [ext(12, 10), ext(16, 14), ext(20, 18)].filter(Boolean).length >= 2;
    const ring = dd(L[8], L[0]) > .9*dd(L[5], L[0]) && dd(L[4], L[0]) > .8*dd(L[5], L[0]);  /* 동그라미가 손바닥 밖으로 나와 있음 */
    return others || ring; }),
  /* 두 손 모아 볼에 대기: 두 손이 모두 보이고, 가깝고, 얼굴 높이·얼굴 옆 */
  cheek: (H, B) => { if (!B.face || !H.length) return false;
    const near = h => h.c.y > B.face.y - 2*h.size && h.c.y < B.face.y + 2.5*h.size && Math.abs(h.c.x - B.face.x) < 4.5*h.size;
    return H.some(near); },   /* 한 손이든 두 손이든 볼 옆에 있으면 돼요 */
  /* 가슴에 두 손: 두 손이 가깝고 얼굴보다 확실히 아래, 가운데 */
  chest: (H, B) => H.length >= 2 && B.face && dd(H[0].c, H[1].c) < 3.2*avgSize(H) &&
    H.every(h => h.c.y > B.face.y + 3*h.size) && Math.abs((H[0].c.x + H[1].c.x)/2 - B.face.x) < 3.5*avgSize(H),
  /* 머리에 손: 한 손이 눈보다 위, 얼굴 근처 */
  head: (H, B) => !!B.face && H.some(h => h.c.y < B.face.y - (B.eyeD ? B.eyeD*.8 : h.size*.6) && Math.abs(h.c.x - B.face.x) < 3*h.size),
  /* 팔 위로: 두 손이 얼굴보다 위 (얼굴이 안 보이면 화면 위쪽) */
  arm: (H, B) => H.length >= 2 && H.every(h => B.face ? h.c.y < B.face.y - 1.2*h.size : h.c.y < 60)
};
let HWAVE = [];
/* 손 흔들기: 손이 좌우로 2번 이상 크게 왔다 갔다 */
function handWave(now, H){
  if (!H.length){ HWAVE = []; return 0; }
  const h = H[0]; HWAVE.push({t:now, x:h.c.x/h.size}); HWAVE = HWAVE.filter(p => now - p.t < 1600);
  return reversals(HWAVE.map(p => p.x), .9);
}

function onPose(label, prob, pose, now, hands){
  LAB = label === LAB.label ? {label, run:LAB.run + 1} : {label, run:1};
  const B = body(pose);
  B.H = handInfo(hands || []);
  if (B.nose && window.P5CAM) { const p = P5CAM.toPct(B.nose); if (p) CAM.lastFace = {x:p.x, y:p.y, t:now}; }
  if (B.nose && B.sc && window.P5CAM){
    /* 머리 꼭대기 위 = 코에서 어깨너비만큼 위. 가까이 오면 스티커도 커짐 */
    const top = P5CAM.toPct({x:B.nose.x, y:B.nose.y - .95*B.sc}), a = P5CAM.toPct({x:B.nose.x - B.sc/2, y:B.nose.y}), b = P5CAM.toPct({x:B.nose.x + B.sc/2, y:B.nose.y});
    if (top && a && b) CAM.lastHead = {x:Math.min(85, Math.max(15, top.x)), y:Math.min(70, Math.max(14, top.y)), s:Math.min(1.6, Math.max(.6, Math.abs(a.x - b.x)/40)), t:now};
  }
  if (STICK && cur === 'pose' && CAM.lastHead && CAM.lastHead.t === now) moveSticker(CAM.lastHead);
  if (cur === 'pose' && TARGET) check(now, B);
  else if (['home','my','their'].indexOf(cur) !== -1) globalHead(now, B);
}
let STICK = null;
function moveSticker(h){
  const el = $('arSticker'); if (!el || !STICK) return;
  /* 부드럽게 따라가기 */
  STICK.x += (h.x - STICK.x)*.35; STICK.y += (h.y - STICK.y)*.35; STICK.s += (h.s - STICK.s)*.2;
  el.style.left = STICK.x.toFixed(1)+'%'; el.style.top = STICK.y.toFixed(1)+'%';
  el.style.setProperty('--s', STICK.s.toFixed(2));
}
window.APP = {onPose, onState:camState};

/* 끄덕끄덕 / 도리도리: 어깨를 기준으로 머리만 움직였는지, 크게 1.5번 이상 왕복했는지 봐요 */
/* 끄덕/도리: 확실하게 4번 연달아 해야 인식. 중간에 멈추면 처음부터.
   - 위아래(끄덕)와 좌우(도리)를 각각 재고, 한쪽이 확실히 더 클 때만 그쪽으로 세요
   - 고개를 돌리면 눈 사이가 좁아지므로, 최근 정면일 때의 눈 사이를 기준 길이로 써요 */
const NOD_N = 4;       /* 4번 */
const NOD_GAP = 1000;  /* 움직임 사이가 1초 넘게 끊기면 처음부터 */
/* 얼굴이 통째로 위아래·좌우로 움직이는 건 세지 않고, 고개를 '돌리는' 것만 재요.
   - 끄덕: 눈(과 귀)에 비해 코가 아래로 내려갔다 올라오는 것 (고개를 숙였다 드는 회전)
   - 도리: 눈(과 귀) 가운데에서 코가 좌우로 벗어나는 것 (고개를 돌리는 회전)
   크기는 정면일 때 눈 사이 = 1. 카메라 점 떨림보다 훨씬 커야 세요 */
const NOD_THR = {q:.22, r:.3, w:.1, v:.16};  /* 도리도리(w·v)는 눈 사이의 10%로 낮춰서 가볍게 저어도 돼요 */
const NOD_MINPX = 3.5;  /* 아무리 멀리 있어도 이만큼(px)은 움직여야 해요 */
const NOD_MINPX_H = 1.4;  /* 도리도리용 */
let NOD_LAST = 0, NOD_RESET_T = 0;
function revTimes(vals, ts, thr){
  /* 기준보다 크게 움직인 것만 세고, 방향이 바뀐 시각들을 돌려줘요 */
  const out = []; if (vals.length < 3) return out; let lo = vals[0], hi = vals[0], e = vals[0], dir = 0;
  for (let i = 1; i < vals.length; i++){ const v = vals[i];
    if (dir === 0){ lo = Math.min(lo, v); hi = Math.max(hi, v); if (v - lo > thr){ dir = 1; e = v; } else if (hi - v > thr){ dir = -1; e = v; } }
    else if (dir === 1){ if (v > e) e = v; else if (e - v > thr){ dir = -1; out.push(ts[i]); e = v; } }
    else { if (v < e) e = v; else if (v - e > thr){ dir = 1; out.push(ts[i]); e = v; } } }
  return out;
}
function runInfo(times, now){
  /* 마지막에서부터 거꾸로, 1초 이내로 이어진 방향 바뀜 개수와 그 시작 시각 */
  if (!times.length || now - times[times.length-1] > NOD_GAP) return {n:0, t0:now};
  /* 너무 빠른 뒤집힘(0.2초 안)은 사람이 아니라 카메라 점이 튄 것이라 거기서 끊어요 */
  let n = 1, i = times.length - 1; for (; i > 0; i--){ const d = times[i] - times[i-1]; if (d <= NOD_GAP && d >= 200) n++; else break; } return {n, t0:times[i]};
}
function nodShake(now, B){
  const none = {nod:false, shake:false, p:0, n:0, dir:'', msg:'고개를 4번 끄덕이거나 좌우로 저어요'};
  /* 확실히 잡힌 점만 써요 (흐릿한 점은 튀어서 가만히 있어도 움직인 것처럼 보여요) */
  const nose = B.nose, le = B.le, re = B.re;
  const eyeD = le && re ? Math.hypot(le.x - re.x, le.y - re.y) : 0;
  if (!nose || eyeD < 4) return Object.assign({}, none, {n:0});
  const eye = {x:(le.x + re.x)/2, y:(le.y + re.y)/2};
  const ear = B.lea && B.rea ? {x:(B.lea.x + B.rea.x)/2, y:(B.lea.y + B.rea.y)/2} : null;
  NOSE.push({t:now, ed:eyeD, qp:nose.y - eye.y, wp:nose.x - eye.x, rp:ear ? nose.y - ear.y : null, vp:ear ? nose.x - ear.x : null});
  NOSE = NOSE.filter(p => now - p.t < 6000);
  if (NOSE.length < 8) return none;
  const ed0 = Math.max(...NOSE.map(p => p.ed));
  const norm = {q:ed0, r:ed0, w:ed0, v:ed0};
  /* 떨림을 줄이려고 앞뒤 2칸씩(5칸) 평균 */
  const med = a => a.map((v, i) => { const w = a.slice(Math.max(0, i-1), i+2).sort((x, y) => x - y); return w[w.length >> 1]; });  /* 한 번 튄 점 지우기 */
  const sm = a => med(a).map((v, i, b) => { const w = b.slice(Math.max(0, i-2), i+3); return w.reduce((s, x) => s + x, 0)/w.length; });
  /* 귀가 대부분 장면에서 잡혔을 때만 귀 기준도 써요 */
  const earOK = NOSE.filter(p => p.rp !== null).length > NOSE.length*.8;
  const T = NOSE.map(p => p.t), sig = k => sm(NOSE.map(p => p[k+'p'] === null ? (p.qp*0) : p[k+'p']/norm[k]));
  const S = {q:sig('q'), w:sig('w'), r:earOK ? sig('r') : sig('q').map(() => 0), v:earOK ? sig('v') : sig('w').map(() => 0)};
  /* 화면이 200px이라 얼굴이 작게 잡혀요. 도리도리는 최소 움직임도 1.4px로 낮춰야 실제로 10%가 돼요 */
  const thr = k => Math.max(NOD_THR[k], (k === 'w' || k === 'v' ? NOD_MINPX_H : NOD_MINPX)/norm[k]);
  const R = {}; Object.keys(S).forEach(k => R[k] = runInfo(revTimes(S[k], T, thr(k)), now));
  const best = (a, b) => R[a].n >= R[b].n ? R[a] : R[b];
  const V = best('q','r'), H = best('w','v');
  /* 지금 이어지는 동안 위아래·좌우 중 어느 쪽이 확실히 컸나 (기준 크기 대비) */
  const t0 = Math.min(V.n ? V.t0 : now, H.n ? H.t0 : now) - 600;
  const amp = k => { const v = S[k].filter((_, i) => T[i] >= t0); return v.length ? (Math.max(...v) - Math.min(...v))/thr(k) : 0; };
  const aV = Math.max(amp('q'), amp('r')), aH = Math.max(amp('w'), amp('v'));
  let dir = '', run = 0;
  /* 한쪽이 확실히(1.6배 이상) 커야 하고, 그 크기도 기준의 1.6배 이상이어야 세요 */
  if (V.n && aV > 1.6*aH && aV >= 1.6){ dir = 'nod'; run = V.n; }
  else if (H.n && aH > 1.6*aV && aH >= 1.6){ dir = 'shake'; run = H.n; }
  /* 4번 끄덕이면 방향이 7~8번 바뀌어요. 방향 바뀜 1~2→1번, 3~4→2번, 5~6→3번, 7→4번 */
  const n = run ? Math.min(NOD_N, Math.ceil(run/2)) : 0;
  const moving = run > 0 || V.n > 0 || H.n > 0;
  if (NOD_LAST > 0 && !moving) NOD_RESET_T = now;   /* 세던 중에 멈추면 '처음부터' 안내 */
  NOD_LAST = moving ? Math.max(run, 1) : 0;
  const word = dir === 'nod' ? '끄덕끄덕' : '도리도리';
  let msg = none.msg;
  if (n >= 1) msg = '잘 하고 있어요 · '+word+' '+n+'번'+(n < NOD_N ? ' (4번까지 '+(NOD_N - n)+'번 더)' : '');
  else if (moving) msg = '좋아요, 계속 움직여요';
  else if (now - NOD_RESET_T < 1600) msg = '멈췄어요 · 처음부터 4번 움직여요';
  const NEED = 2*NOD_N - 1, ok = run >= NEED;
  return {nod:ok && dir === 'nod', shake:ok && dir === 'shake', p:Math.min(1, run/NEED), n, dir, msg};
}
function check(now, B){
  const id = TARGET.id, it = ITEM[id], key = it.poses[0];
  if (TARGET.kind === 'ask' && (id === 'arm' || id === 'condition')){
    if (id === 'condition'){ const m = nodShake(now, B); $('holdBar').style.width = (m.p*100)+'%'; $('holdText').textContent = m.msg; if (m.nod) done('yes'); else if (m.shake) done('no'); }
    if (id === 'arm'){ const r = armRatio(B); $('holdBar').style.width = (r*100)+'%'; if (r > .45) done(); }
    return;
  }
  if (id === 'condition'){
    /* 한 장면만 보는 모델은 '움직임'을 못 알아봐서, 끄덕/도리는 머리 움직임으로만 판단 */
    const m = nodShake(now, B);
    $('holdBar').style.width = (m.p*100)+'%'; $('holdText').textContent = m.msg;
    if (m.nod) done('yes'); else if (m.shake) done('no');
    return;
  }
  if (id === 'arm'){
    /* 팔을 올린 채 4초 버텨야 인식. 그동안 가장 높이 올린 만큼 막대가 참 */
    const r = armRatio(B), up = (hasClass('arm') && isClass('arm')) || r > .45 || HRULES.arm(B.H, B);
    const ic = document.querySelector('#armIc'); if (ic) ic.outerHTML = IC.arm(r, 'ic" id="armIc');
    if (!up){ HOLD.start = 0; armPeak = 0; $('holdBar').style.width = '0'; $('holdText').textContent = '두 팔을 위로 올려 주세요'; return; }
    if (!HOLD.start) HOLD.start = now;
    armPeak = Math.max(armPeak, r);
    const p = Math.min(1, (now - HOLD.start)/4000);
    $('holdBar').style.width = (p*100)+'%'; $('holdText').textContent = '그대로 계세요 · '+Math.max(1, Math.ceil((1-p)*4))+'초';
    if (p >= 1){ const pk = Math.max(armPeak, .6); armPeak = 0; HOLD.start = 0; finishArm(pk); }
    return;
  }
  if (id === 'greet'){
    const hr = handWave(now, B.H);
    if (hr >= 2 || (hasClass('wave') && isClass('wave'))) return done();
  }
  if (id === 'greet' && !hasClass('wave')){
    if (B.lw && B.rw && B.sw && B.lw.y < B.sy && B.rw.y < B.sy){
      [B.lw, B.rw].forEach((w, i) => { WAVE[i].push({t:now, x:w.x/B.sw}); WAVE[i] = WAVE[i].filter(p => now - p.t < 1500); });
      const rv = WAVE.map(a => reversals(a.map(p => p.x), .25)); $('holdBar').style.width = Math.min(100, (rv[0] + rv[1])*25)+'%';
      if (rv[0] >= 2 && rv[1] >= 2) done();
    } else WAVE = [[],[]];
    return;
  }
  /* 머리에 손(4초), 동그라미, OK, 볼에 손, 가슴에 손, 손 흔들기, 추가한 포즈(클래스) */
  let ok = false;
  /* 티처블 머신 · 몸 위치 규칙 · 손 인식 중 하나만 맞아도 돼요 */
  if (key === 'head') ok = (hasClass('head') && LAB.label === POSE.head.cls) || RULES.head(B);
  else {
    if (hasClass(key)) ok = isClass(key);
    if (!ok && typeof RULES[key] === 'function') ok = RULES[key](B);
  }
  /* OK는 손가락을 볼 수 있으면 손가락 모양으로만 판단 (손바닥만 들어도 되던 문제 방지) */
  if (key === 'ok' && HANDLM.state === 'ready' && B.H.length && !hasClass('ok')) ok = HRULES.ok(B.H, B);
  /* 양손 모아 내밀기도 손이 보이면 손 모양(손등인지)으로만 판단 */
  /* 손 인식이 켜져 있으면 두 손이 다 보이고 손등일 때만 돼요.
     예전에는 손이 안 잡힌 순간엔 몸 점(팔 위치)만 보거나, 티처블 머신이 '동그라미'라고 하면 손바닥이어도 통과했어요 */
  if (key === 'circle' && HANDLM.state === 'ready') ok = HRULES.circle(B.H, B);
  if (!ok && HRULES[key]) ok = HRULES[key](B.H, B);
  if (!ok){ HOLD.start = 0; $('holdBar').style.width = '0'; $('holdText').textContent = '따라 해 보세요'; return; }
  const ms = key === 'head' ? 4000 : hasClass(key) ? 0 : (HOLD_MS[key] || 1000);
  if (!HOLD.start) HOLD.start = now;
  const p = ms ? Math.min(1, (now - HOLD.start)/ms) : 1;
  $('holdBar').style.width = (p*100)+'%'; $('holdText').textContent = key === 'head' ? '그대로 계세요 · '+Math.ceil((1-p)*4)+'초' : '잘 하고 계세요, 조금만 더';
  if (p >= 1) done();
}
function done(val){ TARGET = null; $('holdBar').style.width = '100%'; $('holdText').textContent = ''; setTimeout(() => poseDone(val), 500); }
function globalHead(now, B){
  return;  /* 아픈 곳은 포즈 없이 몸 그림으로 바로 가서, 머리에 손 올리기 지름길은 없앴어요 */
  if (!live('pain')) return;
  const on = (hasClass('head') && LAB.label === POSE.head.cls) || RULES.head(B) || HRULES.head(B.H, B);
  if (on){ if (!GHEAD) GHEAD = now; if (now - GHEAD > 4000){ GHEAD = 0; poseKind = 'pain'; poseId = 'pain'; if (isG()){ REC.pain = null; REC.mark('pain', null, {}, ''); } openBodyMap(); } } else GHEAD = 0;
}

/* ============================================================
   두 기기 실시간 연결 (Firebase Realtime Database)
   rooms/{코드}/days/{날짜}/{A|B}  : 오늘 상태 카드
   rooms/{코드}/events/{id}        : 하트·인사·목소리·추가 포즈 {from,to,type,text,voice,t}
   rooms/{코드}/asks/{A|B}/{항목}  : 상대에게 받은 질문
   rooms/{코드}/stamps/{A|B}       : 받은 도장 수
   rooms/{코드}/online/{A|B}       : 지금 앱을 켜 두었는지
   방을 만든 사람 = A(내부 grandma), 들어온 사람 = B(내부 grandson)
   ============================================================ */
const store = {get(k){ try { return JSON.parse(localStorage.getItem('cima.'+k)); } catch(e){ return null; } }, set(k, v){ try { localStorage.setItem('cima.'+k, JSON.stringify(v)); } catch(e){} }};
const dayKey = () => { const d = new Date(); return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0'); };
const R2 = {grandma:'A', grandson:'B'}, FROM_R = {A:'grandma', B:'grandson'};
/* 밤 12시 지나면 오늘 것 초기화 */
setInterval(() => SYNC.rollDay(), 20000);
const SYNC = {
  on:false, room:null, db:null, connected:false, partnerOnline:false, t0:0, first:true,
  root(){ return this.db.ref('rooms/'+this.room); },
  init(){
    if (this.db) return true;
    try { if (!window.firebase) return false; if (!firebase.apps.length) firebase.initializeApp(FIREBASE_CONFIG); this.db = firebase.database(); return true; } catch(e){ console.warn(e); return false; }
  },
  connect(room, role){
    if (!this.init()) return false;
    this.on = true; this.room = room; OWNER = role; this.t0 = Date.now(); this.first = true;
    /* 예시 데이터 지우고 서버 값으로 채움 */
    Object.assign(today.grandma, blank()); Object.assign(today.grandson, blank());
    received.grandma.length = 0; received.grandson.length = 0; asked.grandma.length = 0; asked.grandson.length = 0; stamps.grandma = 0; stamps.grandson = 0;
    const me = R2[OWNER], pt = R2[other(OWNER)], root = this.root();
    this.db.ref('.info/connected').on('value', sn => {
      this.connected = !!sn.val(); refresh();
      if (this.connected){ const o = root.child('online/'+me); o.onDisconnect().remove(); o.set(true); }
    });
    root.child('online/'+pt).on('value', sn => { this.partnerOnline = !!sn.val(); refresh(); });
    this.dayK = dayKey(); this.listenDay();
    root.child('stamps').on('value', sn => { const v = sn.val() || {}; stamps.grandma = v.A || 0; stamps.grandson = v.B || 0; refresh(); });
    ['grandma','grandson'].forEach(who => root.child('asks/'+R2[who]).on('value', sn => {
      const v = sn.val() || {}, before = asked[who].map(a => a.id);
      asked[who].length = 0; Object.keys(v).sort((a, b) => v[a].t - v[b].t).forEach(id => asked[who].push({id, from:FROM_R[v[id].from]}));
      if (who === OWNER) asked[who].forEach(a => { if (before.indexOf(a.id) === -1 && v[a.id].t > this.t0) toastAsk(a.id, v[a.id].t); });
      refresh();
    }));
    root.child('events').orderByChild('t').startAt(this.t0 - 36*3600*1000).on('child_added', async sn => {
      const e = sn.val(); if (!e || FROM_R[e.to] !== OWNER) return;
      const x = {type:e.type, text:e.text || '', from:FROM_R[e.from], t:e.t, item:e.item, frames:e.frames, re:e.re || '', reItem:e.reItem || ''};
      if (e.type === 'clip' && e.item){
        if (e.t > this.t0) cancelDiff(e.item);  /* 영상 알림만 남기기 */
        const k = e.clip || keyOf(new Date(e.t));
        const ck = e.from+'/'+k+'/'+e.item; CLIPT[ck] = Math.max(CLIPT[ck] || 0, e.t || 0);
        if (!e.frames){ const v = await getClip(e.from, k, e.item, e.t); if (!v) return; x.frames = v.frames; }
        const newest = (e.t || 0) >= CLIPT[ck];   /* 더 최근 대답 영상이 이미 있으면 예전 것으로 덮지 않아요 */
        if (newest && k === dayKey()){ CLIPS[FROM_R[e.from]][e.item] = x.frames; CLIPTXT[FROM_R[e.from]][e.item] = e.text || ''; }
        if (newest && e.from === 'A'){ CIDX[k] = CIDX[k] || {}; CIDX[k][e.item] = e.text || ''; }
      }
      if (e.voice){ try { x.blob = await (await fetch(e.voice)).blob(); } catch(err){} }
      received[OWNER].push(x);
      if (e.t > this.t0) toastEvent(x);
      refresh();
    });
    return true;
  },
  /* 날이 바뀌면(밤 12시) 오늘 칸과 오늘 영상을 비우고 새 날짜를 들어요 */
  rollDay(){
    const k = dayKey(); if (!this.dayK){ this.dayK = k; return; } if (k === this.dayK) return;
    const old = this.dayK; this.dayK = k;
    Object.assign(today.grandma, blank()); Object.assign(today.grandson, blank());
    ['grandma','grandson'].forEach(w => { Object.keys(CLIPS[w]).forEach(i => delete CLIPS[w][i]); Object.keys(CLIPTXT[w]).forEach(i => delete CLIPTXT[w][i]); });
    if (this.on){ this.root().child('days/'+old).off(); this.first = true; this.listenDay(); }
    refresh();
  },
  listenDay(){
    const k = this.dayK;
    this.root().child('days/'+k).on('value', sn => {
      if (k !== this.dayK) return;
      const v = sn.val() || {};
      ['grandma','grandson'].forEach(who => {
        const nv = norm(v[R2[who]]), ov = Object.assign({}, today[who], {pain:today[who].pain.slice()});
        Object.assign(today[who], nv);
        if (!this.first && who === other(OWNER) && !isG()) diffToast(ov, nv);
      });
      this.first = false; refresh();
    });
  },
  /* 방금 대답한 항목만 저장해요. 예전에는 그날 기록 전체를 이 기기에 있던 값으로 덮어써서,
     다른 창·기기에 남아 있던 예전 값이 최근 대답을 되돌리는 일이 있었어요 */
  saveToday(id){ if (!this.on) return; const ref = this.root().child('days/'+dayKey()+'/'+R2[OWNER]);
    if (id && id in today[OWNER]) ref.update({[id]: today[OWNER][id]}); else ref.set(Object.assign({}, today[OWNER])); },
  stamp(who){ if (!this.on) return; this.root().child('stamps/'+R2[who]).transaction(n => (n || 0) + 1); },
  ask(who, id){ if (!this.on) return; this.root().child('asks/'+R2[who]+'/'+id).set({from:R2[OWNER], t:Date.now()}); },
  answered(id){ if (!this.on) return; this.root().child('asks/'+R2[OWNER]+'/'+id).remove(); },
  async event(ev){
    if (!this.on) return;
    const e = {from:R2[OWNER], to:R2[other(OWNER)], type:ev.type, t:Date.now()};
    if (ev.text) e.text = ev.text;
    if (ev.item) e.item = ev.item;
    if (ev.re) e.re = ev.re;
    if (ev.reItem) e.reItem = ev.reItem;
    if (ev.frames && ev.item){
      /* 영상은 날짜별 칸에 따로 두고, 소식에는 어디 있는지만 (하트·인사가 영상 때문에 밀리지 않게) */
      const k = dayKey(); e.clip = k;
      this.root().child('clips/'+e.from+'/'+k+'/'+ev.item).set({frames:ev.frames, text:ev.text || '', t:e.t});
      this.root().child('clipIdx/'+e.from+'/'+k+'/'+ev.item).set(ev.text || '');
    }
    if (ev.blob && ev.blob.size){ if (ev.blob.size > 4e6){ e.text = '목소리가 너무 길어요'; } else e.voice = await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(ev.blob); }); }
    this.root().child('events').push(e);
  },
  leave(){
    if (this.on && this.db){ try { this.root().child('online/'+R2[OWNER]).remove(); this.root().off(); ['days/'+(this.dayK || dayKey()),'stamps','events','asks/A','asks/B','online/A','online/B'].forEach(k => this.root().child(k).off()); this.db.ref('.info/connected').off(); } catch(e){} }
    this.on = false; this.room = null; store.set('pair', null); store.set('solo', null);
  }
};
function norm(v){
  const b = blank(); if (!v) return b;
  Object.keys(b).forEach(k => { if (v[k] !== undefined && v[k] !== null) b[k] = v[k]; });
  b.pain = Array.isArray(v.pain) ? v.pain.slice() : v.pain ? Object.values(v.pain) : [];
  return b;
}
function refresh(){ if (['home','my','their','talk','week','settings','peer','choose'].indexOf(cur) !== -1) render(cur); }

/* ---------- 상대 소식 알림 카드 (위에서 내려옴) ---------- */
const TQ = []; let TBUSY = false;
/* 알림은 '지금 둘 다 켜 두고 있을 때' 방금 일어난 일만 띄워요.
   - 화면이 꺼져 있거나 다른 탭이면 띄우지 않고 버려요
   - 30초 넘게 지난 일(잠자기·인터넷 끊김 뒤 한꺼번에 도착한 것)은 띄우지 않아요
   - 여러 개가 겹치면 줄 세우지 않고 가장 최근 것 하나만 보여 줘요 */
let QUIET_UNTIL = 0;
const quietNow = () => { QUIET_UNTIL = Date.now() + 4000; TQ.length = 0; };
document.addEventListener('visibilitychange', () => { if (!document.hidden) quietNow(); });
window.addEventListener('online', quietNow);
window.addEventListener('focus', () => { if (Date.now() - (window.__lastBlur || 0) > 30000) quietNow(); });
window.addEventListener('blur', () => { window.__lastBlur = Date.now(); });
function toast(o){
  const now = Date.now();
  if (document.hidden || now < QUIET_UNTIL) return;
  if (o.t && now - o.t > 30000) return;
  o.at = now; TQ.length = 0; TQ.push(o); if (!TBUSY) nextToast();
}
function nextToast(){
  let o = TQ.shift(); while (o && Date.now() - o.at > 15000) o = TQ.shift();
  if (!o){ TBUSY = false; return; } TBUSY = true;
  const el = $('toast');
  el.className = 'toast' + (o.alert ? ' alert' : '');
  el.innerHTML = '<span class="t-ic">'+o.icon+'</span><span class="t-tx"><span class="t-who">'+esc(o.who || NAME[other(OWNER)]+'의 소식')+'</span><span class="t-main">'+esc(o.main)+'</span></span>'+(o.btn ? '<button class="t-btn" type="button">'+esc(o.btn)+'</button>' : '');
  const close = () => { el.classList.remove('on'); clearTimeout(tm); setTimeout(nextToast, 450); };
  el.onclick = ev => { if (o.act && ev.target.closest('.t-btn')) o.act(el); else if (o.go && cur !== 'pose' && cur !== 'pain') go(o.go); close(); };
  void el.offsetWidth; el.classList.add('on');
  chime();
  if (o.say) speak(o.say);
  const tm = setTimeout(close, o.ms || 6000);
}
/* 알림 효과음 없음 */
function chime(){ return; try { const c = actx(), t = c.currentTime; [660, 880].forEach((f, i) => { const g = c.createGain(), os = c.createOscillator(); os.frequency.value = f; os.connect(g); g.connect(c.destination); g.gain.setValueAtTime(.0001, t+i*.15); g.gain.exponentialRampToValueAtTime(.15, t+i*.15+.02); g.gain.exponentialRampToValueAtTime(.0001, t+i*.15+.35); os.start(t+i*.15); os.stop(t+i*.15+.4); }); } catch(e){} }
/* 할머니가 포즈로 대답하면 대답(바로)과 영상(몇 초 뒤)이 따로 와서 알림이 두 번 떴어요.
   대답 알림은 잠깐 기다렸다가, 그사이 같은 항목 영상이 오면 영상 알림 하나만 띄워요 */
const DIFF_WAIT = {};
function laterToast(id, o){ clearTimeout(DIFF_WAIT[id]); DIFF_WAIT[id] = setTimeout(() => { delete DIFF_WAIT[id]; toast(o); }, 8000); }
function cancelDiff(id){ if (DIFF_WAIT[id]){ clearTimeout(DIFF_WAIT[id]); delete DIFF_WAIT[id]; } }
function diffToast(ov, nv){
  const pt = NAME[other(OWNER)];
  ['condition','meal','med','sleep'].forEach(id => {
    if (nv[id] && nv[id] !== ov[id]){
      const it = ITEM[id], w = id === 'condition' ? (nv[id] === 'yes' ? '괜찮아요' : '좀 힘들어요') : (nv[id] === 'yes' ? it.yes : it.no);
      laterToast(id, {icon:'<span class="layer grow">'+IC[id](nv[id], 'ic')+'</span>', who:pt+' · '+it.label, main:w+(nv[id] === 'yes' && id !== 'condition' ? ' ✓' : ''), alert:nv[id] === 'no' && id === 'condition', go:'their', say:pt+', '+w});
    }
  });
  if (nv.arm > 0 && nv.arm !== ov.arm) laterToast('arm', {icon:IC.arm(nv.arm, 'ic'), who:pt+' · 밤잠', main:'잘 잤어요', go:'their', say:pt+', 잘 잤어요'});
  if (nv.pain.length && nv.pain.join() !== ov.pain.join()) laterToast('pain', {icon:IC.pain(nv.pain, 'ic'), who:pt+' · 아픈 곳', main:painText(nv.pain), alert:true, go:'their', say:pt+', '+painText(nv.pain), ms:9000});
}
function toastEvent(x){
  const pt = NAME[other(OWNER)], T = o => toast(Object.assign(o, {t:x.t}));  /* 보낸 시각을 붙여서 늦게 온 건 거르기 */
  if (isG() && ['love','greet','voice','custom'].indexOf(x.type) !== -1) return;  /* 할머니: 답장은 홈의 큰 카드로만 */
  if (x.type === 'love') T({icon:'<span class="layer t-fly">'+IC.heart(null, 'ic')+'</span><span class="layer t-stamp">'+IC.stamp(null, 'ic')+'</span>', who:pt+'의 답장', main:'하트 도장이 찍혔어요', go:HOMEV()});
  else if (x.type === 'greet') T({icon:'<span class="layer t-shake">'+IC.wave(null, 'ic')+'</span>', who:pt+'의 인사', main:greetWord(), go:HOMEV(), say:greetWord()});
  else if (x.type === 'custom') T({icon:'<span class="layer grow">'+IC.custom(null, 'ic')+'</span>', who:pt+'의 몸짓', main:'"'+x.text+'"', go:HOMEV(), say:x.text});
  else if (x.type === 'status'){ PEER_NEW = true; T({icon:'<span class="layer grow">'+recvIcon(x)+'</span>', who:pt+'의 대답', main:x.text || '', go:'peer', say:pt+', '+(x.text || '')}); }
  else if (x.type === 'clip') T({icon:'<img src="'+x.frames[0]+'" alt="">', who:pt+'의 대답', main:x.text || '대답이 왔어요', btn:'보기', ms:12000, act:() => openClip(x.frames, x.text || '', x.text, x.item)});
  else if (x.type === 'voice') T({icon:'<span class="layer">'+IC.mic(null, 'ic')+'</span>', who:pt+'의 목소리', main:'목소리가 왔어요', btn:'듣기', ms:12000, act:el => playVoice(x, el.querySelector('.t-ic svg'))});
}
function toastAsk(id, t){
  toast({t,icon:'<span class="layer">'+askIcon(id).replace('ic" style="width:48px;height:48px','ic')+'</span>', who:ga(other(OWNER))+' 물어봤어요', main:askText(id), btn:'대답하기', ms:12000, say:askText(id), act:() => { if (cur === 'pose' || cur === 'pain') return; if (!isG()) return go('their'); if (id === 'pain') startPose('pain', 'pain'); else openQ(id); }});
}

/* ---------- 시작 화면: 누가 쓰나요? (할머니 / 나) → 가족 방에 바로 연결 ---------- */
const FAMILY_ROOM = 'family';
function choose(role){
  if (SYNC.on) SYNC.leave();
  if (!SYNC.connect(FAMILY_ROOM, role)){ OWNER = role; $('pairMsg').textContent = ''; }
  go('home');
}
document.addEventListener('click', e => { const w = e.target.closest('[data-who]'); if (w) choose(w.getAttribute('data-who')); });
const goSolo = () => go('home');
window.goSolo = goSolo; /* 테스트용 */
$('syncReset').onclick = () => { if (SYNC.on) SYNC.leave(); go('pair'); };
/* 홈의 [뒤로]: 할머니/주아 고르는 처음 화면으로 */
document.addEventListener('click', e => { if (e.target.closest('[data-toroles]')) $('syncReset').click(); });

/* 할머니 버전 설정: 한 번 누르면 열림 */
$('gearHold').onclick = () => go('settings');

go('pair');
})();

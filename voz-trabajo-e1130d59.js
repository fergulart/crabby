/* La voz en vivo de Crabby y de la doctora Nélice.
   Este programa corre aparte, en segundo plano, para que el dibujo no se trabe. Baja los datos de la voz una sola vez,
   los guarda en el aparato y convierte texto en sonido acá mismo: lo que se escribe no sale a ningún lado.
   Las cuentas las hace un motor propio (vozviva/motor.c), con números de 8 bits, que un celular resuelve varias veces
   más rápido que los de coma flotante. */
'use strict';
const VERSION = 'voz-3';
/* los nombres y el peso los pone armar.py */
const ARCHIVOS = ["voz3-1.wasm", "voz3-2.wasm", "voz3-3.wasm", "voz3-4.wasm"];
const PESO = 56787660;
const MOTORES = ["motor-r-cea7eae3.wasm", "motor-s-9df8f5fe.wasm"];
const HZ = 44100;
const TROZO = 3072; // cuántas muestras de sonido cubre cada momento del modelo
const CANALES = 144;

/* ---------- guardar lo bajado, para que la próxima vez arranque enseguida ---------- */
const deposito = () =>
  new Promise((bien, mal) => {
    const p = indexedDB.open('crabby', 1);
    p.onupgradeneeded = () => p.result.createObjectStore('voz');
    p.onsuccess = () => bien(p.result);
    p.onerror = () => mal(p.error);
  });
const enDeposito = async (modo, f) => {
  const db = await deposito();
  try {
    return await new Promise((bien, mal) => {
      const t = db.transaction('voz', modo), q = f(t.objectStore('voz'));
      t.oncomplete = () => bien(q.result);
      t.onerror = t.onabort = () => mal(t.error);
    });
  } finally {
    db.close();
  }
};
const guardado = k => enDeposito('readonly', s => s.get(`${VERSION}/${k}`)).catch(() => null);
const guarda = (k, v) => enDeposito('readwrite', s => s.put(v, `${VERSION}/${k}`)).catch(() => null);
const limpiaViejos = () =>
  enDeposito('readwrite', s => {
    const c = s.openKeyCursor();
    c.onsuccess = () => {
      const q = c.result;
      if (!q) return;
      if (!String(q.key).startsWith(VERSION + '/')) s.delete(q.key);
      q.continue();
    };
    return c;
  }).catch(() => null);

/* ---------- bajar, contando cuánto va ---------- */
const baja = async (archivo, avanza) => {
  const r = await fetch('./' + archivo);
  if (!r.ok) throw Error(`${archivo}: ${r.status}`);
  if (!r.body) {
    const b = new Uint8Array(await r.arrayBuffer());
    avanza(b.length);
    return b;
  }
  const partes = [];
  let n = 0;
  for (const lector = r.body.getReader(); ; ) {
    const { done, value } = await lector.read();
    if (done) break;
    partes.push(value);
    n += value.length;
    avanza(value.length);
  }
  const b = new Uint8Array(n);
  let o = 0;
  for (const p of partes) {
    b.set(p, o);
    o += p.length;
  }
  return b;
};
/* cada archivo es un módulo .wasm que solo lleva datos, en secciones con nombre */
const secciones = b => {
  const S = {}, texto = new TextDecoder();
  let i = 8;
  const largo = () => {
    let r = 0, s = 0, c;
    do {
      c = b[i++];
      r += (c & 127) * 2 ** s;
      s += 7;
    } while (c & 128);
    return r;
  };
  while (i < b.length) {
    i++;
    const n = largo(), fin = i + n, k = largo();
    const nombre = texto.decode(b.subarray(i, i + k));
    S[nombre] = b.subarray(i + k, fin);
    i = fin;
  }
  return S;
};

/* ---------- armar el motor ---------- */
let E = null, memoria = null, letras = null, quieta = 0;
const arma = async pide => {
  let va = 0, aviso = 0;
  const avanza = n => {
    va += n;
    const t = Date.now();
    if (t - aviso > 120) {
      aviso = t;
      postMessage({ t: 'va', k: Math.min(0.97, (va / PESO) * 0.97) });
    }
  };
  /* dos versiones del mismo motor: la primera usa una instrucción que no todos los navegadores tienen */
  let modulo = null;
  for (const m of MOTORES) {
    const b = await baja(m, () => {});
    if (WebAssembly.validate(b)) {
      modulo = await WebAssembly.compile(b);
      break;
    }
  }
  if (!modulo) throw Error('sin motor');
  memoria = new WebAssembly.Memory({ initial: 1400, maximum: 16384 });
  E = (await WebAssembly.instantiate(modulo, { env: { memory: memoria }, m: { sin: Math.sin, cos: Math.cos, exp: Math.exp } })).exports;
  const base = E.base();
  let nuevo = false, voces = null, fin = base;
  /* lo bajado se despliega derecho en la memoria del motor, un archivo por vez, sin copias en el medio */
  const despliega = async b => {
    const S = secciones(b);
    if (S.letras) letras = new Int16Array(S.letras.slice().buffer);
    if (S.voces) voces = S.voces.slice();
    let o = base + new DataView(S.donde.slice().buffer).getUint32(0, true);
    const lector = new Blob([S.datos]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    for (;;) {
      const { done, value } = await lector.read();
      if (done) break;
      new Uint8Array(memoria.buffer).set(value, o);
      o += value.length;
    }
    fin = Math.max(fin, o);
  };
  /* si ya están guardados, de a uno; si no, se bajan juntos y se despliegan a medida que llegan */
  const tengo = await enDeposito('readonly', s => s.getAllKeys()).catch(() => []);
  let turno = Promise.resolve();
  await Promise.all(
    ARCHIVOS.map(async a => {
      const esta = tengo.includes(`${VERSION}/${a}`);
      if (!esta && pide.soloGuardado) throw Error('no está guardada');
      if (!esta) {
        nuevo = true;
        const b = await baja(a, avanza);
        return (turno = turno.then(async () => {
          await despliega(b);
          await guarda(a, b.buffer);
        }));
      }
      return (turno = turno.then(async () => {
        const g = await guardado(a);
        if (!g) throw Error('no está guardada');
        await despliega(new Uint8Array(g));
        avanza(g.byteLength);
      }));
    })
  );
  if (nuevo) limpiaViejos();
  const donde = (fin + 63) & ~63;
  new Uint8Array(memoria.buffer).set(voces, donde);
  if (E.arma(base, donde) !== fin) throw Error('datos incompletos');
  E.limpia();
  quieta = E.reserva(0);
};
/* que la mesa de trabajo alcance para una frase de n letras y T momentos */
const lugar = (n, T) => {
  const falta = quieta + n * 24000 + T * 21500 + 3e6 - memoria.buffer.byteLength;
  if (falta > 0) memoria.grow(Math.ceil(falta / 65536));
};

/* ---------- cuidar la pronunciación ----------
   El motor va mirando el texto mientras arma el sonido. Si una parte casi no la miró, es que se comió esas letras. Se nota
   desde la primera pasada: por eso se prueba con más de un comienzo y se sigue con el que mira todo el texto. */
const RUIDO = n => {
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = Math.sqrt(-2 * Math.log(Math.random() + 1e-9)) * Math.cos(2 * Math.PI * Math.random());
  return x;
};
const DE = 4, A = 5; // las marcas de idioma, adelante y atrás del texto
/* cuánto se miraron las tres letras seguidas menos miradas; 1 sería mirarlas a todas por igual */
const atencion = (mapa, T, signos) => {
  const n = signos.length, N = (n + 3) & ~3, c = [];
  for (let i = DE; i < n - A; i++) {
    if (!/[\p{L}\p{M}]/u.test(signos[i])) continue;
    let s = 0;
    for (let t = 0; t < T; t++) s += mapa[t * N + i];
    c.push(s);
  }
  let peor = 1e9;
  for (let i = 0; i + 3 <= c.length; i++) peor = Math.min(peor, c[i] + c[i + 1] + c[i + 2]);
  return peor > 1e8 ? 1 : ((peor / 12) * n) / T;
};
/* el repaso del final, con la otra mirada del motor: el promedio de los tres tramos de seis letras menos mirados. Cuando se
   comió una palabra da bajo casi siempre, y cuando salió bien casi nunca */
const repaso = (mapa, T, signos, vel) => {
  const n = signos.length, N = (n + 3) & ~3, c = [], s = [];
  for (let i = DE; i < n - A; i++) {
    if (!/[\p{L}\p{M}]/u.test(signos[i])) continue;
    let q = 0;
    for (let t = 0; t < T; t++) q += mapa[t * N + i];
    c.push(q);
  }
  for (let i = 0; i + 6 <= c.length; i++) s.push(c[i] + c[i + 1] + c[i + 2] + c[i + 3] + c[i + 4] + c[i + 5]);
  if (!s.length) return 1;
  s.sort((a, b) => a - b);
  const k = Math.min(3, s.length);
  return ((s.slice(0, k).reduce((a, b) => a + b, 0) / k / 24) * n) / (T * vel);
};
/* con esta nota en la primera pasada vale la pena seguir, y con esta otra en el repaso se da por buena: salieron de comparar
   cientos de tomas con lo que entiende un programa que transcribe */
const PROMETE = 0.17;
/* a las frases cortitas se les pide más, porque son las que peor salen */
const BUENA = letras => 0.39 + 0.07 * Math.max(0, Math.min(1, (60 - letras) / 35));

/* por dónde va la voz: qué letra se dice en cada momento. El camino solo puede ir para adelante */
const camino = (mapa, T, n, t0, t1) => {
  const N = (n + 3) & ~3, B = [];
  for (let t = t0; t <= t1; t++) {
    let a = 0, b = 1e-9;
    for (let i = DE; i < n - A; i++) {
      const v = mapa[t * N + i] ** 2;
      a += v * (i - DE + 0.5);
      b += v;
    }
    B.push([a / b, 1]);
    while (B.length > 1 && B.at(-2)[0] > B.at(-1)[0]) {
      const [x, p] = B.pop(), u = B.at(-1);
      u[0] = (u[0] * u[1] + x * p) / (u[1] + p);
      u[1] += p;
    }
  }
  const C = [];
  for (const [x, p] of B) for (let k = 0; k < p; k++) C.push(x);
  return C;
};

/* ---------- emprolijar el sonido ----------
   Le saca el silencio de las puntas y acorta los de adentro cuando son más largos que una pausa de verdad: eso es lo que
   se oía entrecortado. Devuelve también, treinta veces por segundo, cuánto se abre la boca y por qué letra va */
const VENTANA = 441;
const arregla = (x, mapa, T, n, texto, tono) => {
  const e = [];
  for (let i = 0; i + VENTANA <= x.length; i += VENTANA) {
    let s = 0;
    for (let k = i; k < i + VENTANA; k++) s += x[k] * x[k];
    e.push(Math.sqrt(s / VENTANA));
  }
  const alto = [...e].sort((a, b) => b - a)[Math.floor(e.length * 0.06)] || 0, piso = Math.max(alto * 0.035, 1e-5);
  let i0 = e.findIndex(v => v > piso), i1 = e.length - 1;
  if (i0 < 0) return null;
  while (i1 > i0 && e[i1] <= piso) i1--;
  const M = VENTANA / TROZO, t0 = Math.min(T - 1, Math.floor(i0 * M)), t1 = Math.max(t0, Math.min(T - 1, Math.floor(i1 * M)));
  const C = camino(mapa, T, n, t0, t1), q = n - DE - A;
  const letra = i => {
    const y = i * M - 0.5 - t0, k = Math.max(0, Math.min(C.length - 1, Math.floor(y))), u = Math.min(C.length - 1, k + 1);
    return C[k] + (C[u] - C[k]) * Math.max(0, Math.min(1, y - k));
  };
  /* qué tramos quedan */
  i0 = Math.max(0, i0 - 2);
  i1 = Math.min(e.length - 1, i1 + 5);
  const quedan = [];
  let de = i0;
  for (let i = i0 + 3; i < i1 - 5; i++) {
    if (e[i] > piso) continue;
    let j = i;
    while (j < i1 && e[j + 1] <= piso) j++;
    const signos = texto.slice(Math.max(0, Math.floor(letra(i)) - 3), Math.ceil(letra(j)) + 3);
    const tope = /[.!?]/.test(signos) ? 40 : /[,:;]/.test(signos) ? 24 : 11, sobra = j - i + 1 - tope;
    if (sobra > 2) {
      const corte = i + Math.ceil(tope * 0.55);
      quedan.push([de, corte]);
      de = corte + sobra;
    }
    i = j;
  }
  quedan.push([de, i1 + 1]);
  /* se pegan con un fundido cortito, así no hay chasquidos */
  const F = 132, total = quedan.reduce((s, [a, b]) => s + (b - a) * VENTANA, 0), y = new Float32Array(total), origen = [];
  let o = 0;
  quedan.forEach(([a, b], k) => {
    const p = a * VENTANA, l = (b - a) * VENTANA;
    y.set(x.subarray(p, p + l), o);
    if (k) for (let i = 0; i < F; i++) y[o + i] = (y[o + i] * i) / F + (x[quedan[k - 1][1] * VENTANA + i] || 0) * (1 - i / F);
    origen.push([o, p]);
    o += l;
  });
  for (let i = 0; i < F; i++) {
    y[i] *= i / F;
    y[total - 1 - i] *= i / F;
  }
  /* el volumen, la boca y la letra */
  const paso = (HZ * tono) / 30, boca = [], va = [];
  let s = 0, m = 0;
  for (let k = 0; k * paso < total; k++) {
    const a = Math.floor(k * paso), b = Math.min(total, Math.floor((k + 1) * paso));
    let r = 0;
    for (let i = a; i < b; i++) r += y[i] * y[i];
    boca.push(Math.sqrt(r / Math.max(1, b - a)));
    const [u, p] = origen.findLast(v => v[0] <= a);
    va.push(Math.max(0, Math.min(1, letra((a - u + p) / VENTANA) / q)));
  }
  const sorda = Math.max(...boca) * 0.12;
  for (const v of boca) if (v > sorda) {
    s += v * v;
    m++;
  }
  const g = Math.max(0.3, Math.min(8, 0.139 / (Math.sqrt(s / Math.max(1, m)) || 1)));
  /* las primeras y las últimas letras siempre se completan */
  const v0 = va[0], v1 = va.at(-1) - v0 || 1;
  return { pcm: y, g, abre: boca.map(v => Math.max(0, Math.min(1, Math.pow((v * g) / 0.21, 0.8)))), va: va.map(v => (v - v0) / v1) };
};

/* ---------- decir una frase ---------- */
let corta = 0; // todo pedido con número menor ya no interesa
const fuera = new Set(); // y estos tampoco
const respira = () => new Promise(f => setTimeout(f, 0));
/* repite: cuántas veces más puede intentarlo si se comió algo */
const di = async ({ id, texto, quien, vel = 1, tono = 1, pasos = 5, prueba = 4, repite = 2 }) => {
  const t0 = performance.now(), sigue = () => id >= corta && !fuera.has(id), s = quien === 'crabby' ? 0 : 1;
  const signos = [], ids = [];
  for (const c of `<es>${texto.normalize('NFKD')}</es>`) {
    const k = letras[c.codePointAt(0)] ?? -1;
    if (k >= 0) {
      ids.push(k);
      signos.push(c);
    }
  }
  const n = ids.length, dicho = signos.slice(DE, n - A).join('');
  E.limpia();
  lugar(n, 1);
  const pi = E.reserva(n * 4);
  new Int32Array(memoria.buffer, pi, n).set(ids);
  const dura = E.dura(pi, n, s) / vel, T = Math.max(2, Math.ceil((dura * HZ) / TROZO));
  lugar(n, T);
  E.texto(pi, n, s);
  const t1 = performance.now(), pz = E.reserva(T * CANALES * 4), N = (n + 3) & ~3;
  const Z = () => new Float32Array(memoria.buffer, pz, T * CANALES);
  E.largo(T);
  const pm = E.anota(1), mapa = k => new Float32Array(memoria.buffer, pm + k * T * N * 4, T * N);
  let hechas = 0, mejor = null;
  for (let vez = 0; ; vez++) {
    /* el comienzo: unos pocos intentos de una sola pasada; casi siempre alcanza con el primero o el segundo */
    let inicio = null;
    for (let k = 0; k < prueba; k++) {
      await respira();
      if (!sigue()) return null;
      Z().set(RUIDO(T * CANALES));
      E.anota(1);
      E.pasada(pz, 0, pasos);
      hechas++;
      const nota = atencion(mapa(1), T, signos);
      if (!inicio || nota > inicio.nota) inicio = { nota, z: Z().slice() };
      if (nota >= PROMETE) break;
    }
    Z().set(inicio.z);
    for (let k = 1; k < pasos; k++) {
      await respira();
      if (!sigue()) return null;
      if (k === pasos - 1) E.anota(1);
      E.pasada(pz, k, pasos);
      hechas++;
    }
    const nota = repaso(mapa(0), T, signos, vel);
    if (!mejor || nota > mejor.nota) mejor = { nota, z: Z().slice(), mapa: mapa(0).slice() };
    if (nota >= BUENA(dicho.length) || vez >= repite) break;
  }
  Z().set(mejor.z);
  await respira();
  if (!sigue()) return null;
  const t2 = performance.now(), pw = E.reserva(T * TROZO * 4);
  E.empieza();
  for (let a = 0; a < T; a += 6) {
    E.sonido(pz + a * CANALES * 4, Math.min(6, T - a), pw + a * TROZO * 4);
    if (a % 24 === 18) await respira();
    if (!sigue()) return null;
  }
  const x = new Float32Array(memoria.buffer, pw, Math.min(T * TROZO, Math.floor(dura * HZ)));
  const r = arregla(x, mejor.mapa, T, n, dicho, tono) || { pcm: new Float32Array(441), g: 1, abre: [0], va: [1] }, t3 = performance.now();
  /* partes: lo fijo del principio, cada pasada, y el sonido final, en milésimas */
  return { id, ...r, hz: HZ, dura: dura, nota: mejor.nota, hechas, tardo: (t3 - t0) / 1000, partes: [t1 - t0, (t2 - t1) / hechas, t3 - t2] };
};

/* ---------- los pedidos, de a uno ---------- */
const cola = [];
let ocupado = false, listo = false;
const atiende = async () => {
  if (ocupado || !listo) return;
  ocupado = true;
  while (cola.length) {
    const p = cola.shift();
    if (p.id < corta || fuera.delete(p.id)) continue;
    try {
      const r = await di(p);
      if (r && p.id >= corta && !fuera.has(p.id)) postMessage({ t: 'audio', ...r }, [r.pcm.buffer]);
    } catch (e) {
      postMessage({ t: 'mal', id: p.id, que: String(e?.message || e).slice(0, 200) });
    }
    fuera.delete(p.id);
  }
  ocupado = false;
};
onmessage = async ({ data }) => {
  if (data.t === 'corta') corta = data.id;
  else if (data.t === 'quita') data.ids.forEach(i => fuera.add(i));
  else if (data.t === 'eco') postMessage({ t: 'eco' });
  else if (data.t === 'di') {
    cola.push(data);
    atiende();
  } else if (data.t === 'carga') {
    try {
      const t0 = performance.now();
      await arma(data);
      /* dos frases cortas de prueba: la primera calienta el motor, la segunda mide qué tan rápido es este aparato */
      await di({ id: Infinity, texto: 'Mira.', quien: 'crabby', pasos: 2, prueba: 1, repite: false });
      const p = await di({ id: Infinity, texto: 'Mira, esto es una prueba.', quien: 'nelice', pasos: 3, prueba: 1, repite: false });
      listo = true;
      postMessage({ t: 'lista', demora: Math.round(performance.now() - t0), dura: p.dura, tardo: p.tardo, partes: p.partes });
      atiende();
    } catch (e) {
      postMessage({ t: 'falla', que: String(e?.message || e).slice(0, 200) });
    }
  }
};

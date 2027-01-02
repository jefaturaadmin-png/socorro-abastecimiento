import { initializeApp } from "https://www.gstatic.com/firebasejs/13.0.0/firebase-app.js";
import {
  getAuth, signInWithEmailAndPassword, signOut, onAuthStateChanged, createUserWithEmailAndPassword, updatePassword,
  EmailAuthProvider, reauthenticateWithCredential
} from "https://www.gstatic.com/firebasejs/13.0.0/firebase-auth.js";
import {
  getFirestore, collection, doc, getDoc, getDocs, setDoc as fsSet, updateDoc as fsUpdate, deleteDoc as fsDelete, onSnapshot, query, where,
  serverTimestamp, writeBatch as fsBatch, deleteField
} from "https://www.gstatic.com/firebasejs/13.0.0/firebase-firestore.js";
import { firebaseConfig, DOMINIO, FARMACIAS, NOMBRES_VISIBLES, MOTIVOS_BLOQUEO, MOTIVOS_REACTIVACION, FORM_URGENCIA } from "./config.js?v=202611210300";
import { MODELOS, COLORES_G, PUNTOS_INICIALES, leerUbicacion, fmtDMS, ordenar, linkMaps, matriz, trazo, cargarLeaflet } from "./rutas.js?v=202611091900";
import { crearEditor, ejemploAbastecimiento, FORMAS, COLORES, svgDe, limites, fmtMin, totalMin, UNIDADES } from "./flued.js?v=202611032300";

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
// La proyección de compras (proyeccion.html, dentro de un marco) usa esta misma conexión y sesión.
window.FB = { auth, db, onAuthStateChanged, doc, getDoc, setDoc: fsSet, deleteDoc: fsDelete, collection, getDocs, onSnapshot, query, where };
// sucursal del usuario que entró (o de la vista previa): el módulo de su sucursal solo muestra la suya
window.miFarmUsuario = () => miFarm(); window.enPrevia = () => !!S.prev;
// En la vista previa ("ver como la sucursal X") no se guarda nada: todas las escrituras se rechazan.
const PREVIA = { message: "Vista previa: aquí no se guarda nada. Sal de la vista previa para hacer cambios." };
const setDoc = (...a) => S.prev ? Promise.reject(PREVIA) : fsSet(...a);
const updateDoc = (...a) => S.prev ? Promise.reject(PREVIA) : fsUpdate(...a);
const deleteDoc = (...a) => S.prev ? Promise.reject(PREVIA) : fsDelete(...a);
const writeBatch = d => { const b = fsBatch(d); if (S.prev) b.commit = () => Promise.reject(PREVIA); return b; };

// Cambiar al publicar cambios en proyeccion.html / proyeccion.js, para que el navegador no use la copia vieja.
const VERSION_PROY = "202701021100";
const VERSION_COMP = "202611031900";
// versión de este app.js (la de index.html → app.js?v=…), para saber si se publicó una más nueva
const VERSION_APP = (() => { try { return new URL(import.meta.url).searchParams.get("v") || ""; } catch { return ""; } })();

/* ===================== utilidades ===================== */
const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const hoyISO = () => new Date().toISOString().slice(0, 10);
const aFecha = v => v?.toDate ? v.toDate() : (typeof v === "string" && v ? new Date(v + "T12:00:00") : null);
const fmtF = v => { const d = aFecha(v); return d ? d.toLocaleDateString("es-PE", { day: "2-digit", month: "2-digit", year: "numeric" }) : "–"; };
const fmtFH = v => { const d = aFecha(v); return d ? d.toLocaleDateString("es-PE", { day: "2-digit", month: "2-digit", year: "numeric" }) + "<br>" + d.toLocaleTimeString("es-PE", { hour: "2-digit", minute: "2-digit" }) : "ahora"; };
// "ALMACEN HUANCAS" -> "Sucursal Huancas"; los que no son almacén (DROGUERIA FS) se muestran tal cual.
// Nombre que se ve en pantalla (ALMACEN PRINCIPAL se ve como ALMACEN REAL, etc.).
const visible = f => NOMBRES_VISIBLES[f] || String(f || "");
const nombreFarm = f => /^ALMACEN /.test(visible(f))
  ? "Sucursal " + visible(f).replace(/^ALMACEN /, "").toLowerCase().replace(/(^|[\s.])\p{L}/gu, c => c.toUpperCase())
  : visible(f);
const corto = f => f === "TODAS" ? "Todas las farmacias" : visible(f).replace(/^ALMACEN /, "");
// Productos fuera del catálogo sin código: se guardan con una clave "SC-NOMBRE".
const SIN_COD = "SC-";
const codVis = c => String(c || "").startsWith(SIN_COD) ? "Sin código" : c;
const claveManual = p => {
  const c = p.c.trim().replace(/[\/\s]+/g, "");
  return c || SIN_COD + norm(p.n).replace(/[^A-Z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
};
const claseMotivo = m => (MOTIVOS_BLOQUEO.find(x => x.texto === m)?.clase) || "m-otro";
const tagMotivo = (m, extra = "") => `<span class="tag ${claseMotivo(m)}">${esc(m)}${extra}</span>`;
const norm = s => String(s || "").toUpperCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
function toast(t) { const el = $("toast"); el.textContent = t; el.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => el.hidden = true, 3000); }
function msg(id, texto, error) { const el = $(id); el.hidden = !texto; el.textContent = texto || ""; el.className = "msg" + (error ? " error" : ""); }
function textoError(e) {
  if (e?.code === "permission-denied") return "Firebase rechazó la acción (sin permiso). Revisa que las reglas de firestore.rules estén publicadas y que tu usuario en la colección «usuarios» tenga el rol y la farmacia correctos.";
  if (e?.code === "unavailable") return "Sin conexión. Revisa tu internet e inténtalo de nuevo.";
  return "No se pudo guardar. " + (e?.message || "");
}

/* ===================== estado ===================== */
const S = {
  perfil: null, catalogo: [], catIdx: new Map(), bloqueos: new Map(), usuarios: [],
  subs: [], vista: null, origen: null, sel: {}, ficha: null,
  af: { farm: "", motivo: "", estado: "bloqueado", q: "" }
};
// S.prev: el usuario como el que el administrador está viendo la página (vista previa): su rol, sucursal y módulos
const esAdmin = () => S.perfil?.rol === "admin" && !S.prev;
const esQuimicoV = () => S.prev ? S.prev.rol === "quimico" : S.perfil?.rol === "quimico";
// Vistas que el administrador puede darle a cualquier usuario (se guardan en usuarios/{uid}.vistas). Para agregar otra
// más adelante basta con sumarla aquí y crear su sección en index.html.
// c: color del botón en el menú; ic: ícono; desc: lo que se ve en la pantalla de inicio.
const VISTAS = [
  { id: "drogueria", nombre: "Droguería", vista: "vDrog", c: "kar", ic: "i-tienda", desc: "Stock de droguería, modelo, lo que se necesita y lo que hay que comprar" },
  { id: "porsucursal", nombre: "Módulos por sucursal", vista: "vSucx", c: "suc", ic: "i-tienda", desc: "Un módulo por cada sucursal: stock, lo que necesita y lo que hay que pedir", porSuc: true },
  { id: "kardex", nombre: "Kardex", vista: "vKar", c: "kar", ic: "i-bajar", desc: "Subir el kardex del día y publicar las listas", ayuda: "también publica las listas" },
  { id: "kmov", nombre: "Kardex por producto", vista: "vKmov", c: "kar", ic: "i-buscar", desc: "Los movimientos de un producto uno por uno, por almacén y fechas (como en el sistema)" },
  { id: "localnuevo", nombre: "Local nuevo", vista: "vLoc", c: "suc", ic: "i-tienda", desc: "Lo que necesitaría un local nuevo con la venta promedio de las sucursales que elija, y lo que droguería puede enviar" },
  { id: "ventassuc", nombre: "Ventas sucursales", vista: "vVns", c: "suc", ic: "i-lista", desc: "Notas de venta de las sucursales (vendieron sin tener stock): se busca la boleta en el kardex, por qué no tenía y el seguimiento del correlativo" },
  { id: "dabastecimiento", nombre: "Daniel Abastecimiento", vista: "vDab", c: "suc", ic: "i-lista", desc: "Reposición por reportes + Planificador, en automático: reporte, módulo de la sucursal, planificador, urgencias y notas juntos; el sistema recomienda y usted decide" },
  { id: "planificador", nombre: "Planificador inteligente (prueba)", vista: "vPlan", c: "est", ic: "i-grafico", desc: "Cómo trabajan RELEX o Slimstock con sus datos: clasificación ABC/XYZ, el mejor pronóstico, venta perdida por quiebre, colchón según la variación, aprende de urgencias y correcciones, y reparto por riesgo. No cambia nada" },
  { id: "psicotropicos", nombre: "Psicotrópicos", vista: "vPsi", c: "kar", ic: "i-lista", desc: "Balance trimestral de psicotrópicos con el kardex: cuadro de balance, sustento de ingresos y egresos, reporte e índice de facturas y guías (Excel y PDF)" },
  { id: "lotes", nombre: "Lotes y vencimientos", vista: "vLot", c: "kar", ic: "i-lista", desc: "Subir el reporte de lotes: lote y vencimiento de cada producto con su auxiliar, y el Excel por auxiliar" },
  { id: "segurg", nombre: "Seguimiento de urgencias", vista: "vSeg", c: "suc", ic: "i-lista", desc: "Cada pedido de urgencia contra lo que le llegó a la sucursal (kardex): atendido, parcial o falta atender" },
  { id: "rebates", nombre: "Rebates por factura", vista: "vReb", c: "comp", ic: "i-lista", desc: "Lo comprado por factura y laboratorio (del kardex) y el rebate de cada uno" },
  { id: "indicadores", nombre: "Indicadores", vista: "vInd", c: "est", ic: "i-grafico", desc: "Participación de las sucursales por línea y por familia" },
  { id: "proyeccion", nombre: "Proyección de compras", vista: "vProy", ic: "i-grafico", desc: "Pronóstico, reposición y alertas" },
  { id: "comparativo", nombre: "Comparativo", vista: "vComp", c: "comp", ic: "i-lista", desc: "Comparar precios y proveedores" },
  { id: "mapa", nombre: "Mapa de calor", vista: "vMapa", c: "mapa", ic: "i-grafico", desc: "Ventas por sucursal y mes" },
  { id: "estadistica", nombre: "Estadística Proyx", vista: "vEst", c: "est", ic: "i-grafico", desc: "Pronóstico estadístico por producto" },
  { id: "sucursales", nombre: "Atención a sucursales", vista: "vSuc", c: "suc", ic: "i-tienda", desc: "Qué enviar a cada sucursal", ayuda: "también publica las listas" },
  { id: "faltantes", nombre: "Faltantes de droguería", vista: "vFalt", ic: "i-buscar", desc: "Productos en 0 en droguería que piden las sucursales" },
  // «Lo que me van a atender» ya no se usa: cada sucursal tiene su propio módulo (ver modPropio)
  { id: "pedidos", nombre: "Productos agotados o de extrema urgencia", vista: "vPed", ic: "i-lista", desc: "Lo que cada sucursal pidió de urgencia (desde el formulario)", ayuda: "químicos: ven los de su sucursal" },
  { id: "compras", nombre: "Compras por laboratorio", vista: "vCompL", c: "comp", ic: "i-grafico", desc: "Qué porcentaje de las compras de cada mes fue de cada laboratorio" },
  { id: "evaluacion", nombre: "Evaluación de sucursales", vista: "vEval", c: "est", ic: "i-grafico", desc: "Stock, orden, limpieza, capacidad y BPA de cada sucursal", ayuda: "químicos: ven la de su sucursal" },
  { id: "entregas", nombre: "Recepción de pedidos", vista: "vEnt", c: "suc", ic: "i-lista", desc: "Lo que se le entrega a cada sucursal: revisar y marcar cada producto al recibirlo", todos: true },
  { id: "nuevos", nombre: "Productos que buscan los clientes", vista: "vNue", c: "suc", ic: "i-mas", desc: "Registrar con foto lo que piden y no tenemos; lo ven todas las sucursales", ayuda: "ve lo que reportan todas las sucursales" },
  { id: "flujo", nombre: "Flujograma de abastecimiento", vista: "vFlujo", c: "mapa", ic: "i-lista", desc: "Cómo se trabaja: de la compra al proveedor hasta la atención a sucursales", todos: true },
  { id: "rutas", nombre: "Rutas de reparto", vista: "vRutas", c: "mapa", ic: "i-grafico", desc: "La ruta más corta para repartir a un grupo de sucursales, en el mapa y en Google Maps" },
  { id: "reporep", nombre: "Reposición por reportes", vista: "vRep", c: "suc", ic: "i-lista", desc: "Subir el reporte de ventas de droguería y de cada sucursal y sacar lo que se debe atender (en pantalla y en Excel)" },
  { id: "flued", nombre: "Editor de flujogramas", vista: "vFlued", c: "est", ic: "i-grafico", desc: "Crear y editar flujogramas con figuras, flechas, textos y tiempos" }];
// v.todos: módulo abierto a todos los usuarios (no hace falta activarlo en Usuarios)
// «Módulos por sucursal» se abre en un módulo por cada sucursal (ordenadas por prioridad de ventas, la que más vende primero)
const ordenSucs = () => { let pr = []; try { pr = JSON.parse(localStorage.getItem("prio_sucs") || "[]"); } catch {}
  const suc = FARMACIAS.filter(f => /^ALMACEN /.test(f)); return [...pr.filter(f => suc.includes(f)), ...suc.filter(f => !pr.includes(f))]; };
const expandirSucs = l => l.flatMap(v => !v.porSuc ? [v] : ordenSucs().map((f, i, a) => ({ ...v, nombre: nombreFarm(f), vista: "vSucx:" + f, farm: f,
  desc: `Prioridad ${i + 1} de ${a.length}: stock, lo que necesita y lo que hay que pedir` })));
// cada usuario de una sucursal tiene su propio módulo sin activarlo: los de REAL «Real», los de PARRA «Parra»…, y los de droguería «Droguería»
const modPropio = () => { const f = miFarm(); if (esAdmin() || !f) return [];
  if (f === "DROGUERIA FS") return VISTAS.filter(v => v.id === "drogueria");
  const v = VISTAS.find(x => x.porSuc); return /^ALMACEN /.test(f) && v ? [{ ...v, nombre: nombreFarm(f), vista: "vSucx:" + f, farm: f, desc: "Tu sucursal: stock, venta diaria, lo que necesita y lo que se te va a enviar" }] : []; };
const misVistas = () => { const l = esAdmin() ? expandirSucs(VISTAS) : [...modPropio(), ...expandirSucs(VISTAS.filter(v => v.todos || ((S.prev || S.perfil)?.vistas || []).includes(v.id)))];
  return l.filter((v, i) => l.findIndex(x => x.vista === v.vista) === i); };
const NOMBRE_ROL = { admin: "Administrador", quimico: "Químico", colaborador: "Colaborador" };
const miFarm = () => S.prev ? S.prev.farmacia : S.perfil?.farmacia;
// modo celular: el enlace ?m=<módulo> abre directo ese módulo; en el celular queda recordado (hasta pulsar «Menú completo»)
const MODO_M = (() => {
  const q = new URLSearchParams(location.search).get("m"), cel = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
  try { if (q && cel) localStorage.setItem("modo_m", q); return q || (cel ? localStorage.getItem("modo_m") : null); } catch { return q; }
})();
if (MODO_M) document.body.classList.add("modo-cel");

/* ===================== catálogo ===================== */
async function cargarCatalogo() {
  if (S.catalogo.length) return;
  try {
    const r = await fetch("catalogo.json", { cache: "no-cache" });
    if (!r.ok) throw new Error();
    // laboratorios que pasaron a otro: se leen con el nombre y el código nuevos (HERSIL → MEDIFARMA HUMANOVA, VHH PHARMA → MH PHARMA)
    const alias = l => /^HERS(IL)?\b/i.test(l) ? "MEDIFARMA HUMANOVA S.A." : /^VHH\b/i.test(l) ? "MH PHARMA" : l;
    const aliasCod = l => /^HERS$/i.test(l) ? "MEDI" : /^VHH$/i.test(l) ? "MHPH" : l;
    S.catalogo = (await r.json()).map(p => { const ln = alias(String(p.ln || "")), l = aliasCod(String(p.l || "")); return { c: String(p.c), n: String(p.n), l, ln, k: norm([p.c, p.n, l, ln].join(" ")) }; });
    S.catIdx = new Map(S.catalogo.map(p => [p.c, p]));
  } catch {
    const a = $("avisoGlobal"); a.hidden = false;
    a.textContent = "No se encontró el catálogo de productos (catalogo.json). Súbelo al repositorio junto con la página.";
  }
}
// Productos que están en el kardex pero no en catalogo.json (se publica en red/catalogo junto con las listas)
// Se vuelve a leer si pasaron más de 5 minutos (las listas se publican durante el día y la página puede estar abierta desde antes).
async function cargarCatVivo(forzar) {
  if (!forzar && Date.now() - (S.catVivoT || 0) < 5 * 60000) return 0;
  S.catVivoT = Date.now();
  try {
    const d = await getDoc(doc(db, "red", "catalogo")); if (!d.exists()) return 0;
    return usarCatVivo(d.data());
  } catch { return 0; }   // sin permiso (usuario sin estos módulos) o sin internet: se queda con catalogo.json
}
// En vivo: cuando se publica un kardex nuevo (cambia red/catalogo) la página abierta se actualiza sola:
// catálogo de los buscadores, compras, evaluación y lo que esté a la vista.
function escucharCatVivo() {
  if (S.catSub) return; S.catSub = true;
  S.subs.push(onSnapshot(doc(db, "red", "catalogo"), sn => {
    if (!sn.exists()) return;
    const x = sn.data(), nuevo = S.catPub && x.publicado && x.publicado !== S.catPub;
    S.catPub = x.publicado; S.catVivoT = Date.now(); usarCatVivo(x);
    if (nuevo) {
      S.cp = null; S.evStock = null; S.evR = null; armarPed();
      if (["vCompL", "vEval", "vPed", "vAten", "vNue"].includes(S.vista)) render();
      toast("Datos actualizados con el kardex nuevo");
    }
  }, () => { S.catSub = false; }));
}
// La base de los buscadores es el KARDEX GENERAL (proy_config/maestro): todos los productos que existen y existieron.
// Se escucha en vivo: apenas se sube un kardex, los buscadores de todas las páginas abiertas tienen sus productos.
function escucharKardex() {
  if (S.karSub) return; S.karSub = true;
  S.subs.push(onSnapshot(doc(db, "proy_config", "maestro"), async sn => {
    const a = sn.exists() ? sn.data().asset : ""; if (a) { S.karAct = sn.data().actualizado || ""; vnsRepasar(); }
    if (!a || a === S.karAsset) return;
    const nuevo = !!S.karAsset; S.karAsset = a;
    try {
      // el kardex está comprimido (gzip) y partido en trozos (proy_blobs/{id}/partes)
      const q = await getDocs(collection(db, "proy_blobs", a, "partes"));
      const b64 = q.docs.sort((x, y) => x.id - y.id).map(d => d.data().d).join(""), bin = atob(b64), u = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
      const m = JSON.parse(await new Response(new Blob([u]).stream().pipeThrough(new DecompressionStream("gzip"))).text());
      S.ultAbast = m.ua || {}; S.ultCompra = m.uc || {}; S.karStock = m.stock || {}; S.karProd = m.prod || {}; S.drogStk = drogDeKardex(); if (S.vista === "vPed") pintarPedidos(); else if (S.vista === "vRep") pintarRpCmp(); else if (S.vista === "vSeg") pintarSeg();
      let n = 0;
      for (const [c, pr] of Object.entries(m.prod || {})) {
        const nom = String(pr?.[0] || "").trim(); if (!c || !nom) continue;
        const ya = S.catIdx.get(c);
        if (ya) { if (ya.n !== nom && ya.vivo) { ya.n = nom; ya.k = norm([c, nom, ya.ln].join(" ")); } continue; }
        const p = { c, n: nom, l: "", ln: "", k: norm(c + " " + nom), vivo: true }; S.catalogo.push(p); S.catIdx.set(c, p); n++;
      }
      for (const x of S.ped?.datos || []) if (!x.nom && x.cod) { const pc = prodCat(x.cod); if (pc) { x.cod = pc.c; x.nom = pc.n; x.lab = pc.ln; } }
      if (n && S.vista === "vPed") pintarPedidos();
      if (nuevo) { S.cp = null; S.evStock = null; S.evR = null; armarPed(); if (["vCompL", "vEval", "vPed", "vNue"].includes(S.vista)) render(); toast("Datos actualizados con el kardex nuevo"); }
    } catch (e) { S.karAsset = ""; console.warn("No se pudo leer el kardex general", e); }
  }, () => { S.karSub = false; }));
}
function usarCatVivo(x) {
  {
    let n = 0;
    // formato nuevo: un texto «código<TAB>nombre<TAB>laboratorio» por renglón; el anterior era un mapa {código: [nombre, lab]}
    const filas = x.t ? String(x.t).split("\n").map(l => { const [c, nom = "", lab = ""] = l.split("\t"); return [c, [nom, lab]]; }) : Object.entries(x.p || {});
    for (const [c, [nom, lab = ""]] of filas) {
      if (!c) continue;
      const ya = S.catIdx.get(c); if (ya) { if (!ya.ln && lab) { ya.ln = String(lab); ya.k = norm([c, ya.n, lab].join(" ")); } continue; }
      const p = { c, n: String(nom), l: "", ln: String(lab), k: norm([c, nom, lab].join(" ")) }; S.catalogo.push(p); S.catIdx.set(c, p); n++;
    }
    // pedidos de urgencia leídos antes de que llegara este catálogo: completa sus nombres
    for (const x of S.ped?.datos || []) if (!x.nom && x.cod) { const pc = prodCat(x.cod); if (pc) { x.cod = pc.c; x.nom = pc.n; x.lab = pc.ln; } }
    if (n && S.vista === "vPed") pintarPedidos();
    return n;
  }
}
function buscarCat(texto) {
  const q = norm(texto).trim(); if (!q) return [];
  const exacto = S.catIdx.get(texto.trim());
  const palabras = q.split(/\s+/);
  const r = S.catalogo.filter(p => palabras.every(w => p.k.includes(w))).slice(0, 12);
  return exacto ? [exacto, ...r.filter(p => p !== exacto)] : r;
}

/* ===================== ingreso ===================== */
$("fLogin").addEventListener("submit", async e => {
  e.preventDefault();
  const u = $("lUser").value.trim().toLowerCase();
  let email = u.includes("@") ? u : `${u}@${DOMINIO}`;
  $("lBtn").disabled = true; $("lErr").hidden = true;
  // si el administrador le restableció la contraseña, su usuario entra con otra cuenta (alias/{usuario})
  if (!u.includes("@")) try { const a = await getDoc(doc(db, "alias", u)); if (a.exists() && a.data().email) email = a.data().email; } catch {}
  S.claveIngreso = $("lPass").value;
  try { await signInWithEmailAndPassword(auth, email, $("lPass").value); $("lPass").value = ""; }
  catch (err) {
    const c = err?.code || "";
    $("lErr").textContent = c === "auth/too-many-requests" ? "Demasiados intentos fallidos. Espera unos minutos y vuelve a intentarlo."
      : c === "auth/network-request-failed" ? "Sin conexión a internet. Revisa tu red e inténtalo de nuevo."
      : "Usuario o contraseña incorrectos. Revisa mayúsculas (Bloq Mayús) y que no haya espacios.";
    $("lErr").hidden = false;
  }
  finally { $("lBtn").disabled = false; }
});
$("salir").addEventListener("click", () => signOut(auth));

onAuthStateChanged(auth, async user => {
  S.subs.forEach(u => u()); S.subs = []; S.nueSub = false; S.catSub = false; S.karSub = false; S.gestSub = false; S.karAsset = ""; S.bloqueos = new Map(); S.perfil = null; $("avisoGlobal").hidden = true;
  if (!user) { mostrar("vLogin"); $("top").hidden = true; $("ayuda").hidden = $("ladoIzq").hidden = $("ladoDer").hidden = true; document.body.classList.remove("lado-i", "lado-d"); return; }
  try {
    const snap = await getDoc(doc(db, "usuarios", user.uid));
    if (!snap.exists() || [false, "false"].includes(snap.data().activo)) {
      await signOut(auth);
      $("lErr").textContent = "Tu usuario no está habilitado. Consulta con Abastecimiento."; $("lErr").hidden = false;
      return;
    }
    const datos = snap.data();
    S.perfil = { uid: user.uid, ...datos, rol: String(datos.rol || "").trim().toLowerCase() };
  } catch (e) {
    await signOut(auth);
    $("lErr").textContent = textoError(e); $("lErr").hidden = false;
    return;
  }
  // Primer ingreso (o contraseña restablecida): debe crear su propia contraseña antes de seguir.
  if (S.perfil.cambiarClave === true) {
    $("top").hidden = true; mostrar("vClave");
    // Siempre en blanco: la química escribe su propio nombre en su primer ingreso.
    $("fClave").reset(); $("cErr").hidden = true; $("cNom").focus();
    return;
  }
  await entrar();
});
async function entrar() {
  await cargarCatalogo(); escucharKardex(); escucharCatVivo();
  iniciar();
  revisarPerfil();
}

$("cSalir").addEventListener("click", () => signOut(auth));
$("fClave").addEventListener("submit", async e => {
  e.preventDefault();
  const nueva = $("cNueva").value, err = t => { $("cErr").textContent = t; $("cErr").hidden = !t; };
  const nombre = $("cNom").value.trim().replace(/\s+/g, " ");
  if (nombre.length < 3) return err("Escribe tu nombre completo.");
  if (nueva.length < 6) return err("La contraseña debe tener al menos 6 caracteres.");
  if (nueva !== $("cRepite").value) return err("Las dos contraseñas no coinciden.");
  if (S.claveIngreso && nueva === S.claveIngreso && nueva !== S.claveNueva) return err("Debe ser distinta a la contraseña con la que ingresaste.");
  $("cBtn").disabled = true; err("");
  try {
    // Si en un intento anterior la contraseña ya se cambió y solo falló guardar el nombre, no se cambia de nuevo.
    if (S.claveNueva !== nueva) { await updatePassword(auth.currentUser, nueva); S.claveNueva = nueva; }
    try {
      await updateDoc(doc(db, "usuarios", S.perfil.uid), { nombre, cambiarClave: false, claveCambiada: serverTimestamp() });
    } catch (x) {
      err("Tu contraseña nueva ya quedó guardada (úsala para ingresar), pero no se pudo guardar tu nombre. " + textoError(x));
      return;
    }
    S.perfil.cambiarClave = false; S.perfil.nombre = nombre; S.claveIngreso = S.claveNueva = ""; e.target.reset();
    toast("Contraseña guardada. Úsala desde ahora para ingresar.");
    await entrar();
  } catch (x) {
    err(x?.code === "auth/requires-recent-login" ? "Por seguridad, sal y vuelve a ingresar con la contraseña inicial para cambiarla."
      : x?.code === "auth/weak-password" ? "La contraseña es muy débil. Usa al menos 6 caracteres."
      : textoError(x));
  } finally { $("cBtn").disabled = false; }
});

// Si el perfil se creó a mano con algún dato mal escrito, Firebase rechazará lo que se guarde: avisarlo claro.
function revisarPerfil() {
  const p = S.perfil, prob = [];
  if (!["admin", "quimico", "colaborador"].includes(p.rol)) prob.push(`el campo «rol» debe ser admin, quimico o colaborador (ahora dice "${p.rol}")`);
  if (p.activo !== undefined && p.activo !== true && p.activo !== "true") prob.push(`el campo «activo» debe ser boolean true`);
  if (p.rol === "quimico" && !FARMACIAS.includes(p.farmacia)) prob.push(`el campo «farmacia» ("${p.farmacia || ""}") no coincide con ninguna farmacia de config.js`);
  if (prob.length) avisar({ message: "Tu usuario está mal configurado en Firebase (colección usuarios): " + prob.join("; ") + "." });
}

/* ===================== arranque por rol ===================== */
function iniciar() {
  $("top").hidden = false;
  $("uNombre").textContent = S.perfil.nombre || S.perfil.usuario;
  $("uRol").textContent = esAdmin() ? "Abastecimiento" : S.perfil.rol === "colaborador" ? "Colaborador" : nombreFarm(S.perfil.farmacia);
  montarMotivos("bqMot", "bqMotivo"); montarMotivos("abMot", "abMotivo");

  if (esAdmin()) {
    const opciones = FARMACIAS.map(f => `<option value="${esc(f)}">${esc(visible(f))}</option>`).join("");
    $("abFarm").innerHTML = `<option value="TODAS">Todas las farmacias</option>` + opciones;
    $("uFarm").innerHTML = opciones;
    $("aMot").innerHTML = `<option value="">Todos</option>` + MOTIVOS_BLOQUEO.map(m => `<option>${esc(m.texto)}</option>`).join("");
    S.subs.push(onSnapshot(collection(db, "bloqueos"), snap => {
      S.bloqueos = new Map(snap.docs.map(d => [d.id, { id: d.id, ...d.data() }]));
      render();
    }, e => avisar(e)));
    S.subs.push(onSnapshot(collection(db, "usuarios"), snap => {
      const antes = solicitudesSucursal().length;
      S.usuarios = snap.docs.map(d => ({ uid: d.id, ...d.data() }));
      if (S.usuariosListos && solicitudesSucursal().length > antes) toast("Nueva solicitud de cambio de sucursal");
      S.usuariosListos = true;
      pintarNav(); pintarSolSucursal(); pintarCierreAdmin();
      if (S.vista === "vUsuarios" && !S.editando) pintarUsuarios();   // no borrar lo que se está editando
    }, e => avisar(e)));
    escucharFalt();
    ir("vInicio");
  } else if (S.perfil.rol === "colaborador") {
    // Colaborador: solo ve las vistas que le dio el administrador.
    vigilarPerfil();
    ir("vInicio");
    if (!misVistas().length) avisar({ message: "Tu usuario aún no tiene módulos asignados. Pide a Abastecimiento que te los habilite." });
  } else {
    $("qFarm").textContent = nombreFarm(miFarm());
    const mapas = { propia: new Map(), todas: new Map() };
    const escuchar = (farm, k) => onSnapshot(query(collection(db, "bloqueos"), where("farmacia", "==", farm)), snap => {
      mapas[k] = new Map(snap.docs.map(d => [d.id, { id: d.id, ...d.data() }]));
      S.bloqueos = new Map([...mapas.propia, ...mapas.todas]);
      render();
    }, e => avisar(e));
    S.subs.push(escuchar(miFarm(), "propia"), escuchar("TODAS", "todas"));
    // lo bloqueado en droguería también vale para su sucursal (se guarda aparte: no es un bloqueo que pueda gestionar)
    S.subs.push(onSnapshot(query(collection(db, "bloqueos"), where("farmacia", "==", "DROGUERIA FS")), snap => {
      S.bloqDrog = new Map(snap.docs.map(d => [d.id, { id: d.id, ...d.data() }])); if (S.vista === "vAten") pintarAten();
    }, () => {}));
    // Si el administrador le cambia la sucursal, el rol o la deshabilita, se recarga con los datos nuevos.
    pintarPedidoSucursal();
    S.subs.push(onSnapshot(doc(db, "usuarios", S.perfil.uid), snap => {
      const d = snap.data() || {};
      S.perfil.solicitudSucursal = d.solicitudSucursal; pintarPedidoSucursal();
      S.perfil.cierre = d.cierre; render();
      if (d.farmacia !== S.perfil.farmacia || String(d.rol || "").trim().toLowerCase() !== S.perfil.rol || [false, "false"].includes(d.activo) || d.cambiarClave === true
        || JSON.stringify(d.vistas || []) !== JSON.stringify(S.perfil.vistas || [])) location.reload();
    }));
    ir("vInicio");
  }
  montarAyuda(); escucharAvisos(); escucharVersion(); vigilarVersionPublicada();
  if (/#psi=/.test(location.hash)) setTimeout(() => ir("vPsi"), 300);
  // enlace directo a un módulo (p. ej. ?m=nuevos, el que abre la app instalada en el celular); en el celular se recuerda
  if (misVistas().some(v => v.id === "nuevos")) escucharNue();   // para avisar de lo que registran otros
  const vDir = MODO_M && misVistas().find(v => v.id === MODO_M);
  if (vDir) ir(vDir.vista);
  $("prevBtn").hidden = S.perfil.rol !== "admin";
}
// Si el administrador le cambia el rol, las vistas o lo deshabilita, se recarga con los datos nuevos.
function vigilarPerfil() {
  S.subs.push(onSnapshot(doc(db, "usuarios", S.perfil.uid), snap => {
    const d = snap.data() || {};
    if (String(d.rol || "").trim().toLowerCase() !== S.perfil.rol || [false, "false"].includes(d.activo) || d.cambiarClave === true
      || JSON.stringify(d.vistas || []) !== JSON.stringify(S.perfil.vistas || [])) location.reload();
  }));
}
// el módulo de una sucursal avisa el orden por prioridad de ventas: el menú se reordena
window.pintarNavExt = () => { if (!S.perfil) return; pintarNav(); if (S.vista === "vInicio") pintarInicio(); };
// Después de subir un kardex, los demás módulos abiertos (proyección, estadística, sucursales, mapa) se recargan con los datos nuevos.
window.recargarModulos = origen => {
  for (const id of ["proyFrame", "estFrame", "sucFrame", "mapaFrame", "karFrame", "drogFrame", "sucxFrame", "indFrame", "kmovFrame", "rebFrame"]) {
    const fr = $(id); if (fr?.src && fr.contentWindow !== origen) try { fr.contentWindow.location.reload(); } catch {}
  }
};
function avisar(e) { const a = $("avisoGlobal"); a.hidden = false; a.textContent = e?.code ? textoError(e) : e.message; }

function pintarNav() {
  const pend = [...S.bloqueos.values()].filter(d => d.estado === "bloqueado" && d.solicitud?.estado === "pendiente").length;
  const items = [["vInicio", "🏠 Menú principal", "ini"],
    ...(esAdmin() ? [["vAdmin", "Bloqueos" + (pend ? `<span class="badge">${pend}</span>` : "")],
       ["vUsuarios", "Usuarios" + (solicitudesSucursal().length ? `<span class="badge">${solicitudesSucursal().length}</span>` : "")]]
      : esQuimicoV() ? [["vQuimico", "Bloqueos"]] : []),
    ...misVistas().map(v => [v.vista, v.nombre + (esAdmin() && v.id === "faltantes" && faltSinResp() ? `<span class="badge">${faltSinResp()}</span>` : "") + (v.id === "nuevos" && nueSinVer() ? `<span class="badge">${nueSinVer()}</span>` : ""), v.c])];
  const actual = S.vista === "vFicha" ? S.origen : S.vista;
  pintarMenuBtn?.();
  $("nav").innerHTML = items.map(([v, t, c]) => `<button type="button" data-ir="${v}" ${c ? `class="${c}"` : ""} ${v === actual ? 'aria-current="page"' : ""}>${t}</button>`).join("");
}
$("nav").addEventListener("click", e => { const b = e.target.closest("[data-ir]"); if (b) ir(b.dataset.ir); });

function mostrar(id) { ["vLogin", "vClave", "vInicio", "vQuimico", "vAdmin", "vUsuarios", "vProy", "vComp", "vMapa", "vEst", "vSuc", "vFalt", "vAten", "vPed", "vEval", "vCompL", "vNue", "vEnt", "vFlujo", "vFlued", "vRutas", "vDrog", "vSucx", "vInd", "vKar", "vFicha", "vRep", "vKmov", "vReb", "vSeg", "vLot", "vLoc", "vPlan", "vDab", "vVns", "vPsi"].forEach(v => $(v).hidden = v !== id); }
function ir(vista) {
  // La proyección se carga la primera vez que se abre (es pesada y solo la usa el administrador).
  if (vista === "vProy" && !$("proyFrame").src) $("proyFrame").src = "proyeccion.html?v=" + VERSION_PROY;
  if (vista === "vKar" && !$("karFrame").src) $("karFrame").src = "proyeccion.html?solo=kar&v=" + VERSION_PROY;
  if (vista === "vSeg") setTimeout(pintarSeg, 0);
  if (vista === "vLot") setTimeout(pintarLot, 0);
  if (vista === "vPsi") setTimeout(pintarPsi, 0);
  if (vista === "vLoc") setTimeout(pintarLoc, 0);
  if (vista === "vPlan") setTimeout(pintarPlan, 0);
  if (vista === "vDab") setTimeout(pintarDab, 0);
  if (vista === "vVns") setTimeout(pintarVns, 0);
  if (vista === "vReb" && !$("rebFrame").src) $("rebFrame").src = "proyeccion.html?solo=reb&v=" + VERSION_PROY;
  if (vista === "vKmov" && !$("kmovFrame").src) $("kmovFrame").src = "proyeccion.html?solo=kmov&v=" + VERSION_PROY;
  if (vista === "vSuc" && !$("sucFrame").src) $("sucFrame").src = "proyeccion.html?solo=suc&v=" + VERSION_PROY;
  if (vista === "vEst" && !$("estFrame").src) $("estFrame").src = "proyeccion.html?solo=est&v=" + VERSION_PROY;
  if (vista === "vInd" && !$("indFrame").src) $("indFrame").src = "proyeccion.html?solo=ind&v=" + VERSION_PROY;
  if (vista === "vDrog" && !$("drogFrame").src) $("drogFrame").src = "proyeccion.html?solo=drog&v=" + VERSION_PROY;
  // módulo de una sucursal: el mismo marco, que pasa a mostrar esa sucursal
  if (vista.startsWith("vSucx:")) {
    const f = vista.slice(6), fr = $("sucxFrame");
    window.sucxFarm = f;   // el módulo lee de aquí qué sucursal mostrar (aunque todavía esté cargando)
    if (!fr.src) fr.src = "proyeccion.html?solo=sucx&f=" + encodeURIComponent(f) + "&v=" + VERSION_PROY;
    else try { const w = fr.contentWindow; if (w?.ponerSucursal) w.ponerSucursal(f); else if (w?.document?.readyState === "complete") fr.src = "proyeccion.html?solo=sucx&f=" + encodeURIComponent(f) + "&v=" + VERSION_PROY; } catch {}
  }
  if (vista === "vMapa" && !$("mapaFrame").src) $("mapaFrame").src = "proyeccion.html?solo=mapa&v=" + VERSION_PROY;
  if (vista === "vComp" && !$("compFrame").src) $("compFrame").src = "comparativo.html?v=" + VERSION_COMP;
  S.vista = vista; mostrar(vista.split(":")[0]); render(); scrollTo({ top: 0 }); }
function render() {
  if (!S.perfil) return;
  pintarNav();
  if (S.vista === "vInicio") pintarInicio();
  else if (S.vista === "vQuimico") pintarQuimico();
  else if (S.vista === "vAdmin") pintarAdmin();
  else if (S.vista === "vUsuarios") pintarUsuarios();
  else if (S.vista === "vFicha") pintarFicha();
  else if (S.vista === "vFalt") { escucharFalt(); pintarFalt(); }
  else if (S.vista === "vAten") { escucharAten(); pintarAten(); }
  else if (S.vista === "vPed") { cargarPedidos(); pintarPedidos(); }
  else if (S.vista === "vEval") { cargarEval(); pintarEval(); }
  else if (S.vista === "vCompL") { cargarCompras(); pintarCompras(); }   // escucharFalt vuelve a conectar si se había cortado
  else if (S.vista === "vNue") { escucharNue(); marcarNueVisto(); pintarNue(); }
  else if (S.vista === "vEnt") { escucharEnt(); pintarEnt(); }
  else if (S.vista === "vRep") { escucharRp(); pintarRep(); }
 
  else if (S.vista === "vFlujo") pintarFlujo();
  else if (S.vista === "vFlued") abrirFlued();
  else if (S.vista === "vRutas") abrirRutas();
  if (S.vista !== "vFlued" && document.body.classList.contains("fe-full")) fePantalla(false);
  pintarSel("bq"); pintarSel("ab"); pintarLados();
  $("ayuda").classList.toggle("mini", S.vista !== "vInicio");   // fuera del inicio solo el ícono, para no tapar botones
}

/* ===================== inicio (menú principal) ===================== */
const FRASES = [
  "Hoy es un gran día para crear nuevas oportunidades",
  "Cada producto bien atendido es un paciente que se va contento",
  "Los pequeños detalles hacen la gran diferencia",
  "Trabajar en equipo hace que todo salga mejor",
  "La constancia de hoy es el resultado de mañana",
  "Un buen abastecimiento es el corazón de cada farmacia",
  "Hoy es un buen día para dar lo mejor de ti",
  "Ordenar hoy es ganar tiempo mañana",
  "Tu esfuerzo cuida la salud de muchas familias",
  "Con buena actitud todo problema tiene solución",
  "Cada día es una nueva oportunidad para mejorar",
  "Lo que se mide se puede mejorar",
  "La atención con cariño se nota y se agradece",
  "Juntos llegamos más lejos",
  "Un paso a la vez, pero siempre hacia adelante",
  "La calidad empieza por hacer bien lo sencillo",
  "Hoy siembras, mañana cosechas",
  "Que nunca falte lo que nuestros pacientes necesitan",
  "Las metas grandes se logran con trabajo diario",
  "Tu trabajo importa más de lo que imaginas",
  "Sonríe: el buen ánimo también se contagia",
  "Hacerlo bien a la primera ahorra el doble",
  "La organización es la mejor medicina para el estrés",
  "Cada sucursal cuenta, cada persona suma",
  "Hoy es un gran día para aprender algo nuevo",
  "El compromiso convierte una promesa en realidad",
  "Servir bien es nuestra mejor carta de presentación",
  "Lo importante no es correr, es no detenerse",
  "Con datos claros se toman mejores decisiones",
  "Gracias por ser parte de este gran equipo",
  "La disciplina de hoy es la tranquilidad de mañana"
];
const fechaHoy = () => new Date().toLocaleDateString("es-PE", { day: "2-digit", month: "2-digit", year: "numeric" });
function pintarInicio() {
  const p = S.perfil, hoy = new Date(), dia = Math.floor((hoy - new Date(hoy.getFullYear(), 0, 0)) / 864e5);
  $("iniFrase").textContent = `“${FRASES[dia % FRASES.length]}, Farmacia Socorro.”`;
  const larga = hoy.toLocaleDateString("es-PE", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  $("iniFirma").textContent = larga[0].toUpperCase() + larga.slice(1) + " · " + fechaHoy();
  pintarAvisosInicio();
  $("iniHola").textContent = `Hola, ${(p.nombre || p.usuario || "").split(" ")[0]} 👋 ¿Qué haremos hoy?`;
  const mods = [
    ...(esAdmin() ? [{ vista: "vAdmin", nombre: "Bloqueos", ic: "i-candado", desc: "Productos bloqueados y reactivaciones" },
      { vista: "vUsuarios", nombre: "Usuarios", ic: "i-usuario", desc: "Crear usuarios y darles módulos" }]
      : esQuimicoV() ? [{ vista: "vQuimico", nombre: "Bloqueos", ic: "i-candado", desc: "Bloquear productos en tu farmacia" }] : []),
    ...misVistas()];
  $("iniMods").innerHTML = mods.length ? mods.map(m => `<button type="button" class="ini-mod ${esc(m.c || "")}" data-ir="${m.vista}">
      <span class="im-ic"><svg width="26" height="26"><use href="#${m.ic || "i-lista"}"/></svg></span><b>${esc(m.nombre)}</b><small>${esc(m.desc || "")}</small></button>`).join("")
    : `<p class="muted">Aún no tienes módulos asignados. Pide a Abastecimiento que te los habilite.</p>`;
}
function pintarUsuarioDlg() {
  const p = S.perfil, fila = (k, v) => `<tr><th>${k}</th><td>${v}</td></tr>`;
  $("iniDatos").innerHTML = fila("Nombre", esc(p.nombre || "–")) + fila("Usuario", esc(p.usuario || auth.currentUser?.email || "–"))
    + fila("Rol", esc(NOMBRE_ROL[p.rol] || p.rol)) + (p.farmacia ? fila("Sucursal", esc(nombreFarm(p.farmacia))) : "")
    + fila("Módulos", esAdmin() ? "Todos" : (misVistas().map(v => esc(v.nombre)).join("<br>") || "Ninguno"));
}
$("uAbrir").addEventListener("click", () => {
  pintarUsuarioDlg(); $("iniNomF").hidden = $("iniClaveF").hidden = true; $("iniNomF").reset(); $("iniClaveF").reset();
  msg("iniNomMsg", ""); msg("iniClaveMsg", ""); $("uDlg").showModal();
});
$("uDatosBtn").addEventListener("click", () => { const f = $("iniNomF"); f.hidden = !f.hidden; $("iniClaveF").hidden = true; $("iniNom").value = S.perfil.nombre || ""; if (!f.hidden) $("iniNom").focus(); });
$("uClaveBtn").addEventListener("click", () => { const f = $("iniClaveF"); f.hidden = !f.hidden; $("iniNomF").hidden = true; if (!f.hidden) $("iniActual").focus(); });
$("uDlg").addEventListener("click", e => { if (e.target.closest("[data-cerrar-u]") || e.target === $("uDlg")) $("uDlg").close(); });
$("iniMods").addEventListener("click", e => { const b = e.target.closest("[data-ir]"); if (b) ir(b.dataset.ir); });
$("iniNomF").addEventListener("submit", async e => {
  e.preventDefault();
  const nombre = $("iniNom").value.trim().replace(/\s+/g, " ");
  if (nombre.length < 3) return msg("iniNomMsg", "Escribe tu nombre completo.", true);
  try {
    await updateDoc(doc(db, "usuarios", S.perfil.uid), { nombre, cambiarClave: false });
    S.perfil.nombre = nombre; $("uNombre").textContent = nombre; msg("iniNomMsg", "✓ Nombre guardado."); pintarUsuarioDlg(); if (S.vista === "vInicio") pintarInicio();
  } catch (x) { msg("iniNomMsg", textoError(x), true); }
});
$("iniClaveF").addEventListener("submit", async e => {
  e.preventDefault();
  const actual = $("iniActual").value, nueva = $("iniNueva").value;
  if (nueva.length < 6) return msg("iniClaveMsg", "La contraseña nueva debe tener al menos 6 caracteres.", true);
  if (nueva !== $("iniRepite").value) return msg("iniClaveMsg", "Las dos contraseñas nuevas no coinciden.", true);
  if (nueva === actual) return msg("iniClaveMsg", "La contraseña nueva debe ser distinta a la actual.", true);
  const b = e.target.querySelector("button"); b.disabled = true;
  try {
    const u = auth.currentUser;
    await reauthenticateWithCredential(u, EmailAuthProvider.credential(u.email, actual));
    await updatePassword(u, nueva);
    e.target.reset(); msg("iniClaveMsg", "✓ Contraseña cambiada. Úsala desde ahora para ingresar.");
  } catch (x) {
    msg("iniClaveMsg", ["auth/wrong-password", "auth/invalid-credential", "auth/invalid-login-credentials"].includes(x?.code) ? "La contraseña actual no es correcta."
      : x?.code === "auth/too-many-requests" ? "Demasiados intentos. Espera unos minutos." : x?.code === "auth/weak-password" ? "La contraseña nueva es muy débil." : textoError(x), true);
  } finally { b.disabled = false; }
});

// Avisos a la izquierda e información a la derecha (en pantallas anchas; en las angostas se ven dentro de la página).
function pintarLados() {
  if (!S.perfil) return;
  // cada aviso en su módulo: generales en el menú principal, el cierre en Bloqueos
  const av = [], inf = [], e = !esAdmin() && estadoCierre(S.perfil.cierre);
  if (S.vista === "vInicio") av.push(...htmlAvisos());
  if (S.vista === "vQuimico" && e) av.push(`<div class="aviso cierre-aviso${e.vigente ? "" : " prox"}">${esc(avisoCierre(e))}</div>`);
  if (S.vista === "vAten") {
    if ($("atFiltro").innerHTML.trim()) inf.push(`<div class="at-filtro">${$("atFiltro").innerHTML}</div>`);
  }
  $("avisosLado").innerHTML = av.join(""); $("infoLado").innerHTML = inf.join("");
  $("ladoIzq").hidden = !av.length; $("ladoDer").hidden = !inf.length;
  document.body.classList.toggle("lado-i", !!av.length); document.body.classList.toggle("lado-d", !!inf.length);
}

// Avisos generales: los publica el administrador (colección avisos) y los ven todos en el menú principal
S.avisos = [];
const htmlAvisos = () => S.avisos.map(a => `<div class="aviso general">📢 ${esc(a.texto)}<small>${esc(a.porNombre || "Abastecimiento")} · ${fmtF(a.fecha)}</small></div>`);
// versión de la página: si Abastecimiento pide «recargar a todos», las páginas con esta versión (o posteriores) se recargan solas
function escucharVersion() {
  let primera = true;
  S.subs.push(onSnapshot(doc(db, "app", "version"), sn => { const d = sn.data(); if (primera) { primera = false; S.recargaVista = d?.recarga; return; }
    if (d?.recarga && d.recarga !== S.recargaVista && !esAdmin()) location.reload(); }, () => {}));
}
// VERSIÓN NUEVA PUBLICADA: cada 3 minutos se mira qué versión tiene la página publicada (index.html → app.js?v=…).
// Si es más nueva que la que está abierta, se recarga sola apenas el usuario no esté escribiendo ni con una ventana abierta,
// para que nadie trabaje con una versión vieja (p. ej. la que todavía enviaba los pedidos al formulario de Google).
function vigilarVersionPublicada() {
  if (vigilarVersionPublicada.ok) return; vigilarVersionPublicada.ok = true;
  const revisar = async () => {
    try {
      // se compara con la versión de ESTE app.js (la que se cargó), no con VERSION_PROY (esa es la de proyeccion.html):
      // antes se comparaba con VERSION_PROY y, si no coincidían, la página se recargaba sola cada 3 minutos
      const t = await (await fetch("index.html?_=" + Date.now(), { cache: "no-store" })).text(), v = t.match(/app\.js\?v=(\d+)/)?.[1];
      if (!v || !VERSION_APP || v <= VERSION_APP) return;
      const ocupado = () => document.querySelector("dialog[open]") || ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName) && document.activeElement.value;
      // solo se recarga sola si la pestaña está escondida y nadie escribe; si la está mirando, solo avisa (no se pierde lo que hace)
      if (document.hidden && !ocupado()) return location.reload();
      const av = $("avisoGlobal"); av.hidden = false; av.innerHTML = 'Hay una versión nueva de la página. <button type="button" class="btn sm" onclick="location.reload()">Actualizar ahora</button>';
    } catch {}
  };
  setInterval(revisar, 3 * 60e3); document.addEventListener("visibilitychange", () => { if (!document.hidden) revisar(); });
}
function escucharAvisos() {
  S.subs.push(onSnapshot(collection(db, "avisos"), sn => {
    S.avisos = sn.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (aFecha(b.fecha) || 0) - (aFecha(a.fecha) || 0));
    if (S.vista === "vInicio") render();
  }, () => {}));
}
function pintarAvisosInicio() {
  const h = htmlAvisos(); $("iniAvisos").innerHTML = h.join(""); $("iniAvisos").hidden = !h.length;
  $("iniAdmAv").hidden = !esAdmin(); if (!esAdmin()) return;
  $("avLista").innerHTML = S.avisos.length ? S.avisos.map(a => `<div class="av-item"><span>${esc(a.texto)} <small>· ${fmtF(a.fecha)}</small></span><button type="button" class="btn sm peligro" data-quitar-av="${esc(a.id)}">Quitar</button></div>`).join("")
    : '<small class="muted">No hay avisos publicados.</small>';
}
$("avForm").addEventListener("submit", async e => {
  e.preventDefault(); const texto = $("avTxt").value.trim(); if (!texto) return;
  try { await setDoc(doc(collection(db, "avisos")), { texto, porNombre: S.perfil.nombre || S.perfil.usuario, porUid: S.perfil.uid, fecha: serverTimestamp() }); $("avTxt").value = ""; toast("Aviso publicado para todos"); }
  catch (x) { toast(textoError(x)); }
});
$("avLista").addEventListener("click", async e => {
  const b = e.target.closest("[data-quitar-av]"); if (!b || !confirm("¿Quitar este aviso para todos?")) return;
  try { await deleteDoc(doc(db, "avisos", b.dataset.quitarAv)); toast("Aviso quitado"); } catch (x) { toast(textoError(x)); }
});

// ¿En qué podemos ayudarte hoy? → WhatsApp de Abastecimiento
const WHATSAPP = "51903203799";
function montarAyuda() {
  const p = S.perfil;
  $("ayudaWa").href = `https://wa.me/${WHATSAPP}?text=` + encodeURIComponent(`Hola, soy ${p.nombre || p.usuario}${p.farmacia ? " de " + nombreFarm(p.farmacia) : ""}. Necesito ayuda con Socorro Abastecimiento.`);
  $("ayuda").hidden = false;
}
const ayudaPanel = abrir => { $("ayudaPanel").hidden = !abrir; $("ayudaBurbuja").hidden = abrir || S.ayudaCerrada; };
$("ayudaBtn").addEventListener("click", () => ayudaPanel($("ayudaPanel").hidden));
$("ayudaAbrir").addEventListener("click", () => ayudaPanel(true));
$("ayudaPX").addEventListener("click", () => ayudaPanel(false));
$("ayudaX").addEventListener("click", () => { S.ayudaCerrada = true; $("ayudaBurbuja").hidden = true; });

/* ===================== formulario de bloqueo (químico y admin) ===================== */
function montarMotivos(contId, nombre) {
  $(contId).innerHTML = MOTIVOS_BLOQUEO.map(m => `<label class="${esc(m.clase)}"><input type="radio" name="${nombre}" value="${esc(m.texto)}">${esc(m.texto)}</label>`).join("");
}
function farmDeForm(pre) { return pre === "bq" ? miFarm() : $("abFarm").value; }
function estadoEn(cod, farm) {
  const todas = S.bloqueos.get(`TODAS__${cod}`);
  if (todas?.estado === "bloqueado") return todas;
  const propio = farm === "TODAS" ? null : S.bloqueos.get(`${farm}__${cod}`);
  return propio?.estado === "bloqueado" ? propio : null;
}
// Clave y datos finales del producto elegido (del catálogo o escrito a mano).
function prodFinal(p) {
  if (!p.manual) return p;
  const enCat = p.c.trim() && S.catIdx.get(p.c.trim());
  if (enCat) return enCat;
  const n = p.n.trim().replace(/\s+/g, " ");
  return { c: claveManual(p), n: n ? n.toUpperCase() : `PRODUCTO CÓDIGO ${p.c.trim()}`, l: "", manual: true };
}
function pintarSel(pre) {
  const p = S.sel[pre], box = $(pre + "Sel"), btn = $(pre + "Btn");
  if (!box) return;
  if (!p) { box.hidden = true; box.innerHTML = ""; btn.disabled = true; return; }
  box.hidden = false;
  const farm = farmDeForm(pre);
  btn.textContent = pre === "bq" ? "Bloquear en mi farmacia" : (farm === "TODAS" ? "Bloquear en todas las farmacias" : `Bloquear en ${corto(farm)}`);
  if (p.manual) {
    // El formulario se arma una sola vez para no perder lo que se está escribiendo.
    if (!box.querySelector(".manual")) {
      box.innerHTML = `<span class="cod">Producto que no está en la lista</span>
        <div class="manual">
          <input data-m="c" placeholder="Código (si lo tienes)" value="${esc(p.c)}" autocomplete="off">
          <input data-m="n" placeholder="Nombre del producto" value="${esc(p.n)}" autocomplete="off">
        </div>
        <span class="est"></span>
        <button class="enlace" type="button" data-quitar>Quitar</button>`;
      box.querySelector(p.c ? '[data-m="n"]' : '[data-m="c"]').focus();
    }
    const listo = p.c.trim() || p.n.trim().length >= 3;
    const f = listo ? prodFinal(p) : null, b = f && estadoEn(f.c, farm);
    const est = box.querySelector(".est");
    est.className = "est " + (b ? "mal" : listo ? "ok" : "muted");
    est.textContent = !listo ? "Escribe el código o el nombre (al menos uno)."
      : b ? `Ya está bloqueado${b.farmacia === "TODAS" ? " en todas las farmacias" : ""}: ${b.motivo}`
      : !f.manual ? `Ese código sí está en la lista: ${f.n}`
      : `Se registrará como: ${codVis(f.c) === "Sin código" ? "sin código" : f.c} · ${f.n}`;
    btn.disabled = !listo || !!b || (pre === "bq" && cerradoParaMi());
    return;
  }
  const b = estadoEn(p.c, farm);
  box.innerHTML = `<span class="cod">${esc(p.c)}${p.l ? " · Lab. " + esc(p.l) : ""}</span><b>${esc(p.n)}</b>` +
    (b ? `<span class="est mal">Ya está bloqueado${b.farmacia === "TODAS" ? " en todas las farmacias" : ""}: ${esc(b.motivo)}</span>`
       : `<span class="est ok">Se abastece a ${esc(corto(farm))}</span>`);
  btn.disabled = !!b || (pre === "bq" && cerradoParaMi());
}
function cablearBuscador(pre) {
  const inp = $(pre + "Bus"), res = $(pre + "Res");
  inp.addEventListener("input", () => {
    const r = buscarCat(inp.value);
    res.hidden = !inp.value.trim();
    res.innerHTML = (r.length
      ? r.map(p => `<button type="button" data-c="${esc(p.c)}"><code>${esc(p.c)}</code><span>${esc(p.n)}</span><small>${esc(p.l)}</small></button>`).join("")
      : `<div class="vacio">Ningún producto coincide.</div>`) +
      `<button type="button" class="agregar" data-manual>+ Agregar producto que no está en la lista</button>`;
  });
  // Flechas ↑/↓ recorren los resultados; Enter elige el marcado (o el primero); Esc cierra.
  inp.addEventListener("keydown", e => {
    const ops = [...res.querySelectorAll("button")];
    let i = ops.findIndex(b => b.classList.contains("activo"));
    if ((e.key === "ArrowDown" || e.key === "ArrowUp") && !res.hidden && ops.length) {
      e.preventDefault();
      i = e.key === "ArrowDown" ? (i + 1) % ops.length : (i <= 0 ? ops.length - 1 : i - 1);
      ops.forEach((b, k) => b.classList.toggle("activo", k === i));
      ops[i].scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter") { e.preventDefault(); if (!res.hidden) (ops[i] || ops[0])?.click(); }
    else if (e.key === "Escape") res.hidden = true;
  });
  res.addEventListener("click", e => {
    if (e.target.closest("[data-manual]")) {
      const t = inp.value.trim(), esCod = /^\d+$/.test(t);
      S.sel[pre] = { manual: true, c: esCod ? t : "", n: esCod ? "" : t };
      inp.value = ""; res.hidden = true; msg(pre + "Msg", ""); $(pre + "Sel").innerHTML = "";
      return pintarSel(pre);
    }
    const b = e.target.closest("[data-c]"); if (!b) return;
    S.sel[pre] = S.catIdx.get(b.dataset.c); inp.value = ""; res.hidden = true; msg(pre + "Msg", "");
    pintarSel(pre);
  });
}
cablearBuscador("bq"); cablearBuscador("ab");
// Botón azul de la lupa: muestra los resultados de lo escrito.
document.querySelectorAll("[data-lupa]").forEach(b => b.addEventListener("click", () => {
  const inp = $(b.dataset.lupa + "Bus"); inp.focus(); inp.dispatchEvent(new Event("input"));
}));
["bq", "ab"].forEach(pre => {
  $(pre + "Sel").addEventListener("input", e => {
    const campo = e.target.dataset?.m, p = S.sel[pre]; if (!campo || !p?.manual) return;
    p[campo] = e.target.value; pintarSel(pre);
  });
  $(pre + "Sel").addEventListener("click", e => { if (e.target.closest("[data-quitar]")) { S.sel[pre] = null; pintarSel(pre); } });
});
$("abFarm").addEventListener("change", () => pintarSel("ab"));

async function enviarBloqueo(e) {
  e.preventDefault();
  const pre = e.currentTarget.dataset.pre, elegido = S.sel[pre], farm = farmDeForm(pre);
  if (pre === "bq" && cerradoParaMi()) return msg(pre + "Msg", "El ingreso de información está cerrado por Abastecimiento.", true);
  const motivo = document.querySelector(`input[name="${pre}Motivo"]:checked`)?.value;
  if (!elegido) return msg(pre + "Msg", "Elige un producto.", true);
  if (elegido.manual && !elegido.c.trim() && elegido.n.trim().length < 3) return msg(pre + "Msg", "Escribe el código o el nombre del producto.", true);
  const p = prodFinal(elegido), extra = p.manual ? { fueraCatalogo: true } : {};
  if (!motivo) return msg(pre + "Msg", "Elige el motivo del bloqueo.", true);
  if (estadoEn(p.c, farm)) return msg(pre + "Msg", "Ese producto ya está bloqueado.", true);
  const comentario = $(pre + "Com").value.trim(), revisar = $(pre + "Rev")?.value || null;
  const ahora = serverTimestamp(), quien = { porUid: S.perfil.uid, porNombre: S.perfil.nombre || S.perfil.usuario };
  const lote = writeBatch(db);
  lote.set(doc(db, "bloqueos", `${farm}__${p.c}`), {
    farmacia: farm, codpro: p.c, producto: p.n, laboratorio: p.l || "", estado: "bloqueado",
    alcance: farm === "TODAS" ? "todas" : "farmacia",
    motivo, comentario, revisar, desde: ahora, solicitud: null, ...extra, ...quien
  });
  lote.set(doc(collection(db, "historial")), {
    farmacia: farm, codpro: p.c, producto: p.n, laboratorio: p.l || "", tipo: "bloqueo", motivo, comentario, fecha: ahora, ...extra, ...quien
  });
  $(pre + "Btn").disabled = true;
  try {
    await lote.commit();
    toast(`${p.n} bloqueado en ${corto(farm)}`);
    S.sel[pre] = null; $(pre + "Com").value = ""; if ($(pre + "Rev")) $(pre + "Rev").value = "";
    document.querySelectorAll(`input[name="${pre}Motivo"]`).forEach(r => r.checked = false);
    msg(pre + "Msg", ""); pintarSel(pre);
  } catch (err) { msg(pre + "Msg", textoError(err), true); pintarSel(pre); }
}
$("bqForm").addEventListener("submit", enviarBloqueo);
$("abForm").addEventListener("submit", enviarBloqueo);

/* ===================== químico: pedir cambio de sucursal ===================== */
function pintarPedidoSucursal() {
  const s = S.perfil?.solicitudSucursal;
  $("csPend").hidden = s?.estado !== "pendiente";
  $("csAbrir").hidden = s?.estado === "pendiente";
  if (s?.estado === "pendiente") $("csPendTxt").textContent = `Pediste cambiarte a ${nombreFarm(s.farmacia)}. Abastecimiento lo revisará.`;
  // Avisar solo cuando pasa de pendiente a rechazada mientras está conectada.
  if (S.estadoPedido === "pendiente" && s?.estado === "rechazada") toast(`Tu pedido de cambio a ${nombreFarm(s.farmacia)} fue rechazado.`);
  S.estadoPedido = s?.estado;
}
$("csAbrir").addEventListener("click", () => {
  $("csSel").innerHTML = `<option value="">Elige la sucursal…</option>` + FARMACIAS.filter(f => f !== miFarm())
    .map(f => `<option value="${esc(f)}">${esc(nombreFarm(f))}</option>`).join("");
  $("csForm").hidden = false; $("csAbrir").hidden = true; $("csSel").focus();
});
$("csCancelar").addEventListener("click", () => { $("csForm").hidden = true; msg("csMsg", ""); pintarPedidoSucursal(); });
$("csForm").addEventListener("submit", async e => {
  e.preventDefault();
  if (cerradoParaMi()) return msg("csMsg", "El ingreso de información está cerrado por Abastecimiento.", true);
  const farmacia = $("csSel").value; if (!farmacia) return msg("csMsg", "Elige la sucursal.", true);
  const sol = { farmacia, motivo: $("csMot").value.trim(), estado: "pendiente", fecha: serverTimestamp() };
  try {
    await updateDoc(doc(db, "usuarios", S.perfil.uid), { solicitudSucursal: sol });
    S.perfil.solicitudSucursal = sol; e.target.reset(); $("csForm").hidden = true; msg("csMsg", "");
    toast("Solicitud enviada a Abastecimiento"); pintarPedidoSucursal();
  } catch (err) { msg("csMsg", textoError(err), true); }
});
$("csAnular").addEventListener("click", async () => {
  try { await updateDoc(doc(db, "usuarios", S.perfil.uid), { "solicitudSucursal.estado": "cancelada" }); S.perfil.solicitudSucursal.estado = "cancelada"; pintarPedidoSucursal(); toast("Solicitud anulada"); }
  catch (err) { toast(textoError(err)); }
});

/* ===================== cierre del ingreso de información ===================== */
// El cierre se guarda en el usuario de cada químico: cierre = { desde, hasta (o null), motivo, porNombre }.
// Mientras está vigente, el químico no puede bloquear, pedir reactivación ni pedir cambio de sucursal
// (las reglas de Firestore también lo rechazan). El administrador no tiene cierre.
const aDate = v => v?.toDate ? v.toDate() : v ? new Date(v) : null;
const fmtDH = d => d.toLocaleString("es-PE", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
const aInput = d => d ? new Date(d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 16) : "";
function estadoCierre(c, ahora = Date.now()) {
  const d = aDate(c?.desde), h = aDate(c?.hasta);
  if (!d || (h && ahora >= h)) return null;   // sin cierre o ya terminó
  return { desde: d, hasta: h, motivo: c.motivo || "", vigente: ahora >= d };
}
const cerradoParaMi = () => !esAdmin() && !!estadoCierre(S.perfil?.cierre)?.vigente;
const textoCierre = e => e.vigente
  ? `Ingreso de información cerrado ${e.hasta ? "hasta el " + fmtDH(e.hasta) : "hasta nuevo aviso"}`
  : `El ingreso de información se cerrará el ${fmtDH(e.desde)}${e.hasta ? " y se abrirá el " + fmtDH(e.hasta) : ""}`;
function avisoCierre(e) {
  const t = textoCierre(e), punto = t.endsWith(".") ? " " : ". ";
  return t + (e.vigente ? punto + "Mientras tanto no puedes bloquear productos ni enviar solicitudes." : punto.trim()) + (e.motivo ? " Motivo: " + e.motivo : "");
}
function pintarCierreQuimico() {
  const e = estadoCierre(S.perfil?.cierre), a = $("qCierre");
  a.hidden = !e;
  if (e) { a.className = "aviso cierre-aviso inline-lado" + (e.vigente ? "" : " prox"); a.textContent = avisoCierre(e); }
  $("csAbrir").disabled = !!e?.vigente;
}
const quimicos = () => S.usuarios.filter(u => String(u.rol || "").trim().toLowerCase() !== "admin" && ![false, "false"].includes(u.activo));
function pintarCierreAdmin() {
  const el = $("ciEstado"); if (!el) return;
  const qs = quimicos(), con = qs.map(u => [u, estadoCierre(u.cierre)]).filter(([, e]) => e);
  el.hidden = !con.length; if (!con.length) return;
  const e = con.find(([, x]) => x.vigente)?.[1] || con[0][1];
  const varios = new Set(con.map(([, x]) => +x.desde + "|" + +(x.hasta || 0))).size > 1;
  el.className = "cierre-estado" + (e.vigente ? " activo" : "");
  el.textContent = `${e.vigente ? "🔒 Ingreso cerrado" : "⏱ Cierre programado"} para ${con.length === qs.length ? "todos los usuarios" : con.length + " de " + qs.length + " usuarios"}: `
    + (e.vigente ? "desde " : "") + fmtDH(e.desde) + (e.hasta ? " → " + fmtDH(e.hasta) : " · sin fecha de apertura") + (varios ? " (hay horarios distintos)" : "");
}
function pintarUsuariosCierre() {
  const qs = quimicos().sort((a, b) => (a.farmacia + a.usuario).localeCompare(b.farmacia + b.usuario));
  $("ciUsuarios").innerHTML = `<label class="todo"><input type="checkbox" data-todos> Marcar todos</label>` + qs.map(u =>
    `<label><input type="checkbox" value="${esc(u.uid)}" ${estadoCierre(u.cierre) ? "checked" : ""}> ${esc(u.nombre || u.usuario)} <small>${esc(corto(u.farmacia || ""))}</small></label>`).join("");
}
$("ciAbrir").addEventListener("click", () => {
  const f = $("ciForm"); f.hidden = !f.hidden; if (f.hidden) return;
  const qs = quimicos(), con = qs.filter(u => estadoCierre(u.cierre)), e = con.length ? estadoCierre(con[0].cierre) : null;
  const ahora = new Date(); ahora.setSeconds(0, 0);
  $("ciDesde").value = aInput(e?.desde || ahora); $("ciHasta").value = aInput(e?.hasta); $("ciMot").value = e?.motivo || "";
  const algunos = con.length && con.length < qs.length;
  document.querySelector(`input[name="ciQuien"][value="${algunos ? "algunos" : "todos"}"]`).checked = true;
  pintarUsuariosCierre(); $("ciUsuarios").hidden = !algunos; msg("ciMsg", "");
  f.scrollIntoView({ behavior: "smooth", block: "start" });
});
$("ciCancelar").addEventListener("click", () => { $("ciForm").hidden = true; });
document.querySelectorAll('input[name="ciQuien"]').forEach(r => r.addEventListener("change", () => { $("ciUsuarios").hidden = r.value !== "algunos" || !r.checked; }));
$("ciUsuarios").addEventListener("change", e => { if (e.target.matches("[data-todos]")) $("ciUsuarios").querySelectorAll("input[value]").forEach(x => x.checked = e.target.checked); });
// Guarda el cierre en los usuarios elegidos y lo quita de los demás.
async function guardarCierre(elegidos, cierre) {
  const lote = writeBatch(db); let n = 0;
  for (const u of quimicos()) {
    if (elegidos.has(u.uid)) { lote.update(doc(db, "usuarios", u.uid), { cierre }); n++; }
    else if (u.cierre) lote.update(doc(db, "usuarios", u.uid), { cierre: deleteField() });
  }
  await lote.commit(); return n;
}
$("ciForm").addEventListener("submit", async e => {
  e.preventDefault();
  const desde = $("ciDesde").value ? new Date($("ciDesde").value) : null, hasta = $("ciHasta").value ? new Date($("ciHasta").value) : null;
  if (!desde) return msg("ciMsg", "Elige la fecha y hora del cierre.", true);
  if (hasta && hasta <= desde) return msg("ciMsg", "La fecha para volver a abrir debe ser posterior al cierre.", true);
  if (hasta && hasta <= new Date()) return msg("ciMsg", "La fecha para volver a abrir ya pasó.", true);
  const todos = document.querySelector('input[name="ciQuien"]:checked').value === "todos";
  const elegidos = new Set(todos ? quimicos().map(u => u.uid) : [...$("ciUsuarios").querySelectorAll("input[value]:checked")].map(x => x.value));
  if (!elegidos.size) return msg("ciMsg", "Elige al menos un usuario.", true);
  $("ciBtn").disabled = true;
  try {
    const n = await guardarCierre(elegidos, { desde, hasta, motivo: $("ciMot").value.trim(), porNombre: S.perfil.nombre || S.perfil.usuario, fecha: serverTimestamp() });
    $("ciForm").hidden = true; msg("ciMsg", "");
    toast(`${desde <= new Date() ? "Ingreso cerrado" : "Cierre programado para el " + fmtDH(desde)} · ${n} usuario(s)`);
  } catch (err) { msg("ciMsg", textoError(err), true); }
  finally { $("ciBtn").disabled = false; }
});
$("ciQuitar").addEventListener("click", async () => {
  if (!quimicos().some(u => u.cierre)) { $("ciForm").hidden = true; return toast("No hay ningún cierre"); }
  if (!confirm("¿Quitar el cierre? Todos los usuarios podrán volver a ingresar información.")) return;
  try { await guardarCierre(new Set(), null); $("ciForm").hidden = true; toast("Ingreso abierto para todos"); }
  catch (err) { msg("ciMsg", textoError(err), true); }
});
// El cierre empieza y termina solo a la hora elegida: revisar cada 20 segundos.
setInterval(() => {
  if (!S.perfil) return;
  if (esAdmin()) return pintarCierreAdmin();
  const v = cerradoParaMi() + "|" + !!estadoCierre(S.perfil.cierre);
  if (v !== S.cierreVisto) { S.cierreVisto = v; render(); }
}, 20000);

/* ===================== vista químico ===================== */
$("qFil").addEventListener("input", () => pintarQuimico());
function etiquetaSolicitud(d) {
  const s = d.solicitud; if (!s) return "";
  if (s.estado === "pendiente") return `<span class="tag t-pend">Reactivación pedida</span>`;
  if (s.estado === "rechazada") return `<span class="tag t-rech">Reactivación rechazada</span>`;
  return "";
}
function pintarQuimico() {
  pintarCierreQuimico();
  const q = norm($("qFil").value).trim();
  const activos = [...S.bloqueos.values()].filter(d => d.estado === "bloqueado" && d.farmacia === miFarm());
  const lista = activos
    .filter(d => !q || q.split(/\s+/).every(w => norm(d.codpro + " " + d.producto + " " + (d.laboratorio || "")).includes(w)))
    .sort((a, b) => (aFecha(b.desde) || 0) - (aFecha(a.desde) || 0));
  $("qCount").textContent = activos.length;
  $("qK1").textContent = activos.length;
  $("qK2").textContent = activos.filter(d => d.solicitud?.estado === "pendiente").length;
  $("qK3").textContent = activos.filter(d => d.solicitud?.estado === "rechazada").length;
  const estado = d => d.solicitud?.estado === "pendiente" ? `<span class="tag t-pend">Reactivación pedida</span>`
    : d.solicitud?.estado === "rechazada" ? `<span class="tag t-rech">Reactivación rechazada</span>`
    : `<span class="tag t-bloq">Bloqueado</span>`;
  const accion = d => d.farmacia === "TODAS" ? ["Ver", "i-ojo"] : d.solicitud?.estado === "pendiente" ? ["Ver solicitud", "i-ojo"]
    : d.solicitud?.estado === "rechazada" ? ["Volver a pedir reactivación", "i-reactivar"] : ["Pedir reactivación", "i-reactivar"];
  const boton = d => { const [t, i] = accion(d); return `<button class="btn icono" type="button" data-ficha="${esc(d.id)}" title="${t}" aria-label="${t}"><svg width="18" height="18"><use href="#${i}"/></svg></button>`; };
  $("qTabla").innerHTML = `<thead><tr><th>Producto</th><th>Motivo</th><th>Desde</th><th>Estado</th><th class="der">Acción</th></tr></thead><tbody>` +
    (lista.length ? lista.map(d => `<tr>
      <td class="p"><b>${esc(codVis(d.codpro))} - ${esc(d.producto)}</b><code>${d.laboratorio ? esc(d.laboratorio) + " · " : ""}por ${esc(d.porNombre)}</code></td>
      <td>${tagMotivo(d.motivo)}</td>
      <td class="f">${fmtF(d.desde)}</td>
      <td>${estado(d)}</td>
      <td class="der">${boton(d)}</td>
    </tr>`).join("") : `<tr class="vacia"><td colspan="5">${q ? "Ningún bloqueo coincide con la búsqueda." : "No hay productos bloqueados en tu farmacia."}</td></tr>`) + "</tbody>";
}
$("qTabla").addEventListener("click", e => { const b = e.target.closest("[data-ficha]"); if (b) abrirFicha(b.dataset.ficha); });

/* ===================== vista admin ===================== */
["aMot", "aEst", "aQ", "aLab"].forEach(id => $(id).addEventListener("input", () => { S.af.motivo = $("aMot").value; S.af.estado = $("aEst").value; S.af.q = $("aQ").value; S.af.lab = $("aLab").value; pintarAdmin(); }));
$("aChips").addEventListener("click", e => { const b = e.target.closest("[data-farm]"); if (b) { S.af.farm = b.dataset.farm; pintarAdmin(); } });

// línea del producto (Fármacos, Cosméticos, Pañales…), de clasificacion.json por el nombre del producto
const lineaDe = d => GEN?.lin(d.producto) || GEN?.lin(S.catIdx.get(String(d.codpro))?.n) || "";
function pintarAdmin() {
  if (!GEN) cargarGenericos().then(() => S.vista === "vAdmin" && pintarAdmin());
  pintarCierreAdmin();
  const todos = [...S.bloqueos.values()], act = todos.filter(d => d.estado === "bloqueado");
  const pend = act.filter(d => d.solicitud?.estado === "pendiente");
  const hoy = hoyISO(), hace30 = Date.now() - 30 * 864e5;
  $("k1").textContent = act.length; $("k1s").textContent = `en ${new Set(act.map(d => d.farmacia)).size} farmacias o todas`;
  $("k2").textContent = pend.length;
  $("k3").textContent = act.filter(d => d.revisar && d.revisar <= hoy).length;
  $("k4").textContent = todos.filter(d => d.estado === "activo" && (aFecha(d.reactivado?.fecha) || 0) >= hace30).length;

  // solicitudes
  $("aSol").innerHTML = pend.length ? pend.sort((a, b) => (aFecha(a.solicitud.fecha) || 0) - (aFecha(b.solicitud.fecha) || 0)).map(d => `
    <div class="sol" data-id="${esc(d.id)}">
      <div class="p"><b>${esc(d.producto)}</b><code>${esc(codVis(d.codpro))} · ${esc(corto(d.farmacia))}</code><div>${tagMotivo(d.motivo)} <span class="muted">desde ${fmtF(d.desde)}</span></div></div>
      <div><b>${esc(d.solicitud.motivo)}</b><div class="muted">${esc(d.solicitud.comentario || "Sin comentario")}</div><small class="muted">${esc(d.solicitud.porNombre)} · ${fmtF(d.solicitud.fecha)}</small></div>
      <div class="acc">
        <label class="filtro">Respuesta (opcional)<input type="text" data-resp placeholder="Comentario para el químico"></label>
        <div class="botones"><button class="btn sm verde" type="button" data-aprobar>Aprobar y reactivar</button><button class="btn sm" type="button" data-rechazar>Rechazar</button></div>
      </div>
    </div>`).join("") : `<div class="vacio-sol">No hay solicitudes pendientes.</div>`;

  // chips por farmacia
  const cuenta = f => act.filter(d => d.farmacia === f).length;
  $("aChips").innerHTML = [["", "Todas", act.length], ["TODAS", "Bloqueo general", cuenta("TODAS")], ...FARMACIAS.map(f => [f, corto(f), cuenta(f)])]
    .map(([v, t, n]) => `<button type="button" data-farm="${esc(v)}" aria-pressed="${S.af.farm === v}">${esc(t)}<span>${n}</span></button>`).join("");

  pintarTorta(todos);

  // laboratorios presentes en los bloqueos
  const labs = [...new Set(todos.map(d => d.laboratorio).filter(Boolean))].sort();
  $("aLab").innerHTML = `<option value="">Todos</option>` + labs.map(l => `<option ${l === S.af.lab ? "selected" : ""}>${esc(l)}</option>`).join("");

  // tabla
  const q = norm(S.af.q).trim();
  const lista = todos
    .filter(d => !S.af.farm || d.farmacia === S.af.farm)
    .filter(d => !S.af.lab || d.laboratorio === S.af.lab)
    .filter(d => !S.af.estado || d.estado === S.af.estado)
    .filter(d => !S.af.motivo || d.motivo === S.af.motivo)
    .filter(d => !q || q.split(/\s+/).every(w => norm(d.codpro + " " + d.producto + " " + (d.laboratorio || "")).includes(w)))
    .sort((a, b) => (aFecha(b.desde) || 0) - (aFecha(a.desde) || 0));
  $("aTit").textContent = (S.af.farm ? corto(S.af.farm) : "Todas las farmacias") + ` · ${lista.length}`;
  $("aTabla").innerHTML = `<thead><tr><th>Producto</th><th>Línea</th><th>Farmacia</th><th>Motivo</th><th>Por</th><th>Desde</th><th>Revisar</th></tr></thead><tbody>` +
    (lista.length ? lista.map(d => {
      const vencida = d.estado === "bloqueado" && d.revisar && d.revisar <= hoy;
      return `<tr class="clic ${vencida ? "revisar" : ""}" data-ficha="${esc(d.id)}" tabindex="0">
        <td class="p"><b>${esc(d.producto)}</b><code>${esc(codVis(d.codpro))}${d.fueraCatalogo ? " · fuera de la lista" : ""}${d.laboratorio ? " · " + esc(d.laboratorio) : ""}</code></td>
        <td>${lineaDe(d) ? `<span class="tag">${esc(lineaDe(d))}</span>` : '<span class="muted">–</span>'}</td>
        <td>${esc(corto(d.farmacia))}</td>
        <td>${d.estado === "activo" ? `<span class="tag t-ok">Reactivado</span>` : tagMotivo(d.motivo)} ${d.estado === "bloqueado" ? etiquetaSolicitud(d) : ""}</td>
        <td>${esc(d.porNombre)}</td>
        <td class="f">${fmtF(d.desde)}</td>
        <td class="f ${vencida ? "mal" : ""}">${d.revisar ? fmtF(d.revisar) : "–"}</td>
      </tr>`; }).join("") : `<tr class="vacia"><td colspan="7">No hay registros con estos filtros.</td></tr>`) + "</tbody>";
}
// torta: reparto de los registros por sucursal (respeta laboratorio, motivo, estado y búsqueda; no la farmacia elegida)
const COL_TORTA = ["#14306B", "#2F6FB3", "#1E6B5F", "#B7791F", "#6B4C9A", "#3E8E9E", "#A0522D", "#5C7A2E", "#8A5A83", "#4A5B7A"];
function pintarTorta(todos) {
  const q = norm(S.af.q).trim();
  const base = todos
    .filter(d => !S.af.lab || d.laboratorio === S.af.lab)
    .filter(d => !S.af.estado || d.estado === S.af.estado)
    .filter(d => !S.af.motivo || d.motivo === S.af.motivo)
    .filter(d => !q || q.split(/\s+/).every(w => norm(d.codpro + " " + d.producto + " " + (d.laboratorio || "")).includes(w)));
  const filas = [["TODAS", "Bloqueo general"], ...FARMACIAS.map(f => [f, corto(f)])].map(([f, t]) => [f, t, base.filter(d => d.farmacia === f).length]);
  const con = filas.filter(x => x[2] > 0).sort((a, b) => b[2] - a[2]), cero = filas.filter(x => !x[2]), total = base.length;
  const R = 64, C = 2 * Math.PI * R;
  let acum = 0, arcos = "";
  con.forEach(([f, t, n], i) => {
    const largo = n / total * C, sel = S.af.farm === f;
    arcos += `<circle r="${R}" cx="90" cy="90" fill="none" stroke="${COL_TORTA[i % COL_TORTA.length]}" stroke-width="${sel ? 44 : 36}"
      stroke-dasharray="${Math.max(0, largo - (con.length > 1 ? 1.5 : 0))} ${C}" stroke-dashoffset="${-acum}" data-farm="${esc(f)}" class="${S.af.farm && !sel ? "tenue" : ""}"><title>${esc(t)}: ${n} (${Math.round(n / total * 100)}%)</title></circle>`;
    acum += largo;
  });
  $("aTorta").innerHTML = `<h3>Por sucursal</h3>
    <svg viewBox="0 0 180 180" class="dona" role="img" aria-label="Registros por sucursal"><g transform="rotate(-90 90 90)">${total ? arcos : `<circle r="${R}" cx="90" cy="90" fill="none" stroke="var(--line)" stroke-width="36"/>`}</g>
      <text x="90" y="88" text-anchor="middle" class="n">${total}</text><text x="90" y="108" text-anchor="middle" class="l">registros</text></svg>
    <ul class="ley">${con.map(([f, t, n], i) => `<li><button type="button" data-farm="${esc(f)}" aria-pressed="${S.af.farm === f}"><i style="background:${COL_TORTA[i % COL_TORTA.length]}"></i>${esc(t)}<b>${n}</b><span>${Math.round(n / total * 100)}%</span></button></li>`).join("")}</ul>
    ${cero.length ? `<div class="cero"><b>Sin registros · ${cero.length}</b><ul>${cero.map(([f, t]) => `<li><button type="button" data-farm="${esc(f)}">${esc(t)}<b>0</b></button></li>`).join("")}</ul></div>` : ""}`;
}
$("aTorta").addEventListener("click", e => {
  const x = e.target.closest("[data-farm]"); if (!x) return;
  S.af.farm = S.af.farm === x.dataset.farm ? "" : x.dataset.farm; pintarAdmin();
});
$("aTabla").addEventListener("click", e => { const tr = e.target.closest("[data-ficha]"); if (tr) abrirFicha(tr.dataset.ficha); });
$("aTabla").addEventListener("keydown", e => { const tr = e.target.closest("[data-ficha]"); if (tr && e.key === "Enter") abrirFicha(tr.dataset.ficha); });
$("aSol").addEventListener("click", e => {
  const caja = e.target.closest(".sol"); if (!caja) return;
  const resp = caja.querySelector("[data-resp]").value.trim();
  const d = S.bloqueos.get(caja.dataset.id);
  if (e.target.closest("[data-aprobar]")) reactivar(d, d.solicitud.motivo, resp || d.solicitud.comentario || "");
  if (e.target.closest("[data-rechazar]")) rechazar(d, resp);
});

/* ===================== acciones del administrador ===================== */
async function reactivar(d, motivo, comentario) {
  const ahora = serverTimestamp(), quien = { porUid: S.perfil.uid, porNombre: S.perfil.nombre || S.perfil.usuario };
  const cambio = { estado: "activo", reactivado: { fecha: ahora, motivo, comentario, ...quien } };
  if (d.solicitud?.estado === "pendiente") cambio.solicitud = { ...d.solicitud, estado: "aprobada", respuesta: comentario, respondio: quien.porNombre, fechaRespuesta: ahora };
  const lote = writeBatch(db);
  lote.update(doc(db, "bloqueos", d.id), cambio);
  lote.set(doc(collection(db, "historial")), { farmacia: d.farmacia, codpro: d.codpro, producto: d.producto, tipo: "reactivacion", motivo, comentario, fecha: ahora, ...quien });
  try { await lote.commit(); toast(`${d.producto} reactivado en ${corto(d.farmacia)}`); if (S.vista === "vFicha") cargarHistorial(); }
  catch (e) { toast(textoError(e)); }
}
async function rechazar(d, comentario) {
  const ahora = serverTimestamp(), quien = { porUid: S.perfil.uid, porNombre: S.perfil.nombre || S.perfil.usuario };
  const lote = writeBatch(db);
  lote.update(doc(db, "bloqueos", d.id), { solicitud: { ...d.solicitud, estado: "rechazada", respuesta: comentario, respondio: quien.porNombre, fechaRespuesta: ahora } });
  lote.set(doc(collection(db, "historial")), { farmacia: d.farmacia, codpro: d.codpro, producto: d.producto, tipo: "rechazo", motivo: d.solicitud.motivo, comentario, fecha: ahora, ...quien });
  try { await lote.commit(); toast("Solicitud rechazada"); if (S.vista === "vFicha") cargarHistorial(); }
  catch (e) { toast(textoError(e)); }
}

/* ===================== ficha de producto ===================== */
function abrirFicha(id) { S.ficha = id; S.origen = S.vista === "vFicha" ? S.origen : S.vista; ir("vFicha"); cargarHistorial(); }
$("fVolver").addEventListener("click", () => ir(S.origen || (esAdmin() ? "vAdmin" : "vQuimico")));

async function cargarHistorial() {
  const d = S.bloqueos.get(S.ficha); if (!d) return;
  $("fHist").innerHTML = `<p class="muted">Cargando…</p>`;
  try {
    const snap = await getDocs(query(collection(db, "historial"), where("farmacia", "==", d.farmacia), where("codpro", "==", d.codpro)));
    const ev = snap.docs.map(x => x.data()).sort((a, b) => (aFecha(b.fecha) || Date.now()) - (aFecha(a.fecha) || Date.now()));
    const nombre = { bloqueo: "Bloqueado", solicitud: "Reactivación pedida", reactivacion: "Reactivado", rechazo: "Solicitud rechazada" };
    const clase = { bloqueo: "", solicitud: "t-pend", reactivacion: "t-ok", rechazo: "t-rech" };
    $("fHist").innerHTML = ev.length ? ev.map(e => `
      <div class="ev"><div class="f">${fmtFH(e.fecha)}</div><div>
        <div class="t">${nombre[e.tipo] || e.tipo} ${e.tipo === "bloqueo" ? tagMotivo(e.motivo) : `<span class="tag ${clase[e.tipo]}">${esc(e.motivo)}</span>`}</div>
        <p>${e.comentario ? `"${esc(e.comentario)}"` : "Sin comentario"} — ${esc(e.porNombre)}</p>
      </div></div>`).join("") : `<p class="muted">Sin movimientos registrados.</p>`;
  } catch (e) { $("fHist").innerHTML = `<p class="mal">${esc(textoError(e))}</p>`; }
}

function pintarFicha() {
  const d = S.bloqueos.get(S.ficha); if (!d) return;
  $("fVolver").textContent = "← Volver";
  $("fEyebrow").innerHTML = `<code>${esc(codVis(d.codpro))}</code>${d.fueraCatalogo ? " · fuera de la lista" : ""}${d.laboratorio ? " · Lab. " + esc(d.laboratorio) : ""} · ${esc(corto(d.farmacia))}`;
  $("fTitulo").textContent = d.producto;
  $("fEstado").innerHTML = d.estado === "bloqueado"
    ? `<span class="estado ${claseMotivo(d.motivo)}">Bloqueado desde el ${fmtF(d.desde)}</span>`
    : `<span class="estado t-ok">Se abastece · reactivado el ${fmtF(d.reactivado?.fecha)}</span>`;

  const A = $("fAccion"), s = d.solicitud;
  const radios = (nombre) => `<div class="pills verde">${MOTIVOS_REACTIVACION.map(m => `<label><input type="radio" name="${nombre}" value="${esc(m)}">${esc(m)}</label>`).join("")}</div>`;
  const ultimaRespuesta = s?.estado === "rechazada"
    ? `<div class="msg error">Tu solicitud anterior fue rechazada el ${fmtF(s.fechaRespuesta)}${s.respuesta ? `: "${esc(s.respuesta)}"` : "."}</div>` : "";

  if (d.estado !== "bloqueado") {
    A.innerHTML = `<h2>Se abastece</h2><p class="muted">Reactivado por ${esc(d.reactivado?.porNombre || "–")}: ${esc(d.reactivado?.motivo || "")}. Si hay que volver a bloquearlo, usa el formulario de bloqueo.</p>`;
  } else if (!esAdmin()) {
    if (d.farmacia === "TODAS") {
      A.innerHTML = `<h2>Bloqueo general</h2><p class="muted">Abastecimiento bloqueó este producto en todas las farmacias. Si lo necesitas, consúltalo directamente con Abastecimiento.</p>`;
    } else if (s?.estado === "pendiente") {
      A.innerHTML = `<h2>Reactivación pedida</h2><div class="msg">Enviada el ${fmtF(s.fecha)}: ${esc(s.motivo)}. Abastecimiento la revisará.</div><p class="muted">El producto sigue bloqueado hasta que se apruebe.</p>`;
    } else {
      A.innerHTML = `<h2>Pedir reactivación</h2>${ultimaRespuesta}
        <p class="muted">La reactivación la aprueba Abastecimiento. El producto sigue bloqueado hasta entonces.</p>
        <fieldset><legend>Motivo</legend>${radios("fMot")}</fieldset>
        <div class="campo"><label for="fCom">Comentario</label><textarea id="fCom" rows="3"></textarea></div>
        <div class="msg" id="fMsg" hidden></div>
        <button class="btn verde" type="button" data-pedir ${cerradoParaMi() ? "disabled" : ""}>Enviar solicitud a Abastecimiento</button>`;
    }
  } else {
    A.innerHTML = (s?.estado === "pendiente"
      ? `<div class="msg">Solicitud de ${esc(s.porNombre)} (${fmtF(s.fecha)}): <b>${esc(s.motivo)}</b>${s.comentario ? ` — "${esc(s.comentario)}"` : ""}</div>` : "") + `
      <h2>Reactivar abastecimiento</h2>
      <fieldset><legend>Motivo</legend>${radios("fMot")}</fieldset>
      <div class="campo"><label for="fCom">Comentario</label><textarea id="fCom" rows="3"></textarea></div>
      <div class="msg" id="fMsg" hidden></div>
      <button class="btn verde" type="button" data-reactivar>Reactivar en ${esc(corto(d.farmacia))}</button>
      ${s?.estado === "pendiente" ? `<button class="btn" type="button" data-rechazar-f>Rechazar la solicitud</button>` : ""}`;
    if (s?.estado === "pendiente") { const r = A.querySelector(`input[value="${CSS.escape(s.motivo)}"]`); if (r) r.checked = true; }
  }
}
$("fAccion").addEventListener("click", async e => {
  const d = S.bloqueos.get(S.ficha); if (!d) return;
  const motivo = document.querySelector('input[name="fMot"]:checked')?.value;
  const comentario = $("fCom")?.value.trim() || "";
  if (e.target.closest("[data-rechazar-f]")) return rechazar(d, comentario);
  if (e.target.closest("[data-reactivar]")) {
    if (!motivo) return msg("fMsg", "Elige el motivo de la reactivación.", true);
    return reactivar(d, motivo, comentario);
  }
  if (e.target.closest("[data-pedir]")) {
    if (cerradoParaMi()) return msg("fMsg", "El ingreso de información está cerrado por Abastecimiento.", true);
    if (!motivo) return msg("fMsg", "Elige el motivo.", true);
    const ahora = serverTimestamp(), quien = { porUid: S.perfil.uid, porNombre: S.perfil.nombre || S.perfil.usuario };
    const lote = writeBatch(db);
    lote.update(doc(db, "bloqueos", d.id), { solicitud: { estado: "pendiente", motivo, comentario, fecha: ahora, ...quien } });
    lote.set(doc(collection(db, "historial")), { farmacia: d.farmacia, codpro: d.codpro, producto: d.producto, tipo: "solicitud", motivo, comentario, fecha: ahora, ...quien });
    try { await lote.commit(); toast("Solicitud enviada a Abastecimiento"); cargarHistorial(); }
    catch (err) { msg("fMsg", textoError(err), true); }
  }
});

/* ===================== usuarios (solo admin) ===================== */
$("uRolSel").addEventListener("change", () => { $("uFarm").disabled = $("uRolSel").value !== "quimico"; });
const chkVistas = (sel = []) => VISTAS.filter(v => !v.todos).map(v => `<label class="check"><input type="checkbox" data-vista="${esc(v.id)}" ${sel.includes(v.id) ? "checked" : ""}> ${esc(v.nombre)}${v.ayuda ? ` <small class="muted">(${esc(v.ayuda)})</small>` : ""}</label>`).join("");
$("uVistas").innerHTML = chkVistas();
const vistasDe = el => [...el.querySelectorAll("[data-vista]:checked")].map(x => x.dataset.vista);
// RECARGAR A TODOS: la página abierta vigila el usuario de cada uno y se recarga sola si cambia la lista de módulos («vistas»).
// Se agrega a esa lista una marca «_recarga…» (no es un módulo: no cambia nada de lo que ven) y la página de cada uno se recarga.
$("recargarTodos").addEventListener("click", async () => {
  if (!esAdmin()) return;
  const us = (S.usuarios || []).filter(u => u.uid !== S.perfil.uid && !u.reemplazadoPor);
  if (!confirm(`Se recargará la página a ${us.length} usuarios que la tengan abierta (computadoras y celulares), para que tomen la versión nueva.\n\nNo cambia sus módulos ni cierra su sesión. ¿Continuar?`)) return;
  try {
    const marca = "_recarga" + Date.now();
    for (let i = 0; i < us.length; i += 400) {
      const lote = writeBatch(db);
      for (const u of us.slice(i, i + 400)) lote.update(doc(db, "usuarios", u.uid), { vistas: [...(u.vistas || []).filter(v => !String(v).startsWith("_recarga")), marca] });
      await lote.commit();
    }
    // y para las páginas con la versión nueva: aviso de versión
    try { await setDoc(doc(db, "app", "version"), { v: VERSION_PROY, recarga: marca, fecha: new Date().toISOString() }); } catch {}
    toast(`✔ Listo: las páginas abiertas de ${us.length} usuarios se recargan ahora mismo; quien la tenga cerrada, la abrirá ya actualizada.`);
  } catch (x) { avisar(x); }
});
function pintarUsuarios() {
  const lista = S.usuarios.filter(u => !u.reemplazadoPor).sort((a, b) => (a.rol + a.farmacia + a.usuario).localeCompare(b.rol + b.farmacia + b.usuario));
  const opcFarm = sel => FARMACIAS.map(f => `<option value="${esc(f)}" ${f === sel ? "selected" : ""}>${esc(corto(f))}</option>`).join("");
  const fila = u => `<tr class="${u.activo === false ? "inactivo" : ""}">
      <td class="f">${esc(u.usuario)}</td><td>${u.nombre ? esc(u.nombre) : '<span class="muted">Lo escribirá al ingresar</span>'}</td>
      <td>${NOMBRE_ROL[u.rol] || esc(u.rol)}${(u.vistas || []).filter(id => !String(id).startsWith("_recarga")).map(id => `<br><span class="tag">${esc(VISTAS.find(v => v.id === id)?.nombre || id)}</span>`).join("")}</td><td>${esc(u.farmacia ? corto(u.farmacia) : "–")}</td>
      <td>${u.cambiarClave === true ? '<span class="tag t-pend">Aún no cambia su contraseña</span>' : '<span class="tag t-ok">Contraseña propia</span>'}${u.activo === false ? ' <span class="tag t-rech">Deshabilitado</span>' : ""}</td>
      <td class="der"><div class="botones-fila">${u.uid === S.perfil.uid ? '<span class="muted">Tú</span>' :
        `<button class="btn sm" type="button" data-editar="${esc(u.uid)}">Editar</button>
         <button class="btn sm" type="button" data-toggle="${esc(u.uid)}">${u.activo === false ? "Habilitar" : "Deshabilitar"}</button>
         <button class="btn sm" type="button" data-reset="${esc(u.uid)}" title="Si olvidó su contraseña: le das una temporal y al entrar crea la suya">🔑 Restablecer contraseña</button>`}</div></td>
    </tr>`;
  // Fila de edición debajo del usuario elegido.
  const edicion = u => `<tr class="editando"><td colspan="6">
      <div class="edit-grid" data-uid="${esc(u.uid)}">
        <label class="filtro">Nombre<input data-e="nombre" value="${esc(u.nombre || "")}" maxlength="60" placeholder="Nombre completo"></label>
        <label class="filtro">Sucursal<select data-e="farmacia" ${u.rol !== "quimico" ? "disabled" : ""}>${opcFarm(u.farmacia)}</select></label>
        <label class="filtro">Rol<select data-e="rol">${["quimico", "colaborador", "admin"].map(r => `<option value="${r}" ${u.rol === r || (r === "quimico" && !NOMBRE_ROL[u.rol]) ? "selected" : ""}>${NOMBRE_ROL[r]}</option>`).join("")}</select></label>
        <div class="filtro">Vistas<div class="vistas-chk">${chkVistas(u.vistas || [])}</div></div>
        <label class="check"><input type="checkbox" data-e="cambiarClave" ${u.cambiarClave === true ? "checked" : ""}> Pedirle nombre y contraseña nueva en su próximo ingreso</label>
        <div class="botones-fila"><button class="btn sm primario" type="button" data-guardar>Guardar cambios</button><button class="btn sm" type="button" data-cancelar>Cancelar</button></div>
      </div>
      <small class="ayuda">Los bloqueos ya registrados se quedan en la sucursal donde se hicieron. Si está conectada, el cambio se le aplica al instante.</small>
    </td></tr>`;
  $("uTabla").innerHTML = `<thead><tr><th>Usuario</th><th>Nombre</th><th>Rol</th><th>Farmacia</th><th>Contraseña</th><th class="der">Acciones</th></tr></thead><tbody>` +
    (lista.length ? lista.map(u => fila(u) + (S.editando === u.uid ? edicion(u) : "")).join("") : `<tr class="vacia"><td colspan="6">Sin usuarios.</td></tr>`) + "</tbody>";
}
$("uTabla").addEventListener("change", e => {
  // Un administrador no tiene sucursal.
  if (e.target.dataset.e === "rol") e.target.closest(".edit-grid").querySelector('[data-e="farmacia"]').disabled = e.target.value !== "quimico";
});
$("uTabla").addEventListener("click", async e => {
  const ed = e.target.closest("[data-editar]");
  if (ed) { S.editando = S.editando === ed.dataset.editar ? null : ed.dataset.editar; return pintarUsuarios(); }
  if (e.target.closest("[data-cancelar]")) { S.editando = null; return pintarUsuarios(); }
  if (e.target.closest("[data-guardar]")) {
    const g = e.target.closest(".edit-grid"), v = k => g.querySelector(`[data-e="${k}"]`);
    const rol = v("rol").value, cambio = {
      nombre: v("nombre").value.trim().replace(/\s+/g, " "),
      rol, farmacia: rol === "quimico" ? v("farmacia").value : "",
      cambiarClave: v("cambiarClave").checked, vistas: vistasDe(g)
    };
    try { await setDoc(doc(db, "usuarios", g.dataset.uid), cambio, { merge: true }); S.editando = null; toast("Usuario actualizado"); pintarUsuarios(); }
    catch (err) { toast(textoError(err)); }
    return;
  }
  const rs = e.target.closest("[data-reset]"); if (rs) return restablecerClave(S.usuarios.find(x => x.uid === rs.dataset.reset));
  const b = e.target.closest("[data-toggle]"); if (!b) return;
  const u = S.usuarios.find(x => x.uid === b.dataset.toggle);
  try { await setDoc(doc(db, "usuarios", u.uid), { activo: u.activo === false }, { merge: true }); toast(u.activo === false ? "Usuario habilitado" : "Usuario deshabilitado"); }
  catch (err) { toast(textoError(err)); }
});
// Olvidó su contraseña: Firebase no deja cambiar la de otra persona desde la página, así que se le crea una cuenta
// nueva con una contraseña temporal, se le copia su perfil (rol, sucursal, módulos) y su usuario apunta a la cuenta
// nueva (alias/{usuario}). La cuenta vieja queda deshabilitada. En su próximo ingreso crea su propia contraseña.
async function restablecerClave(u) {
  if (!u || !confirm(`¿Restablecer la contraseña de ${u.nombre || u.usuario}?\n\nSe le dará una contraseña temporal; al ingresar tendrá que crear la suya.`)) return;
  const temp = "Socorro" + String(crypto.getRandomValues(new Uint32Array(1))[0] % 9000 + 1000);
  const email = `${u.usuario}.r${Date.now().toString(36)}@${DOMINIO}`;
  const app2 = initializeApp(firebaseConfig, "reset-" + Date.now()), auth2 = getAuth(app2);
  try {
    const cred = await createUserWithEmailAndPassword(auth2, email, temp);
    const { uid: _uid, ...perfil } = u;
    await setDoc(doc(db, "usuarios", cred.user.uid), { ...perfil, activo: true, cambiarClave: true, emailLogin: email, reemplazadoPor: deleteField(), restablecido: serverTimestamp() }, { merge: true });
    await setDoc(doc(db, "alias", u.usuario), { email, uid: cred.user.uid, fecha: serverTimestamp() });
    await setDoc(doc(db, "usuarios", u.uid), { activo: false, reemplazadoPor: cred.user.uid }, { merge: true });
    await signOut(auth2).catch(() => {});
    $("rsUsr").textContent = u.usuario; $("rsClave").textContent = temp; $("rsDlg").showModal();
  } catch (err) { toast(err?.code === "permission-denied" ? "Falta publicar las reglas nuevas (firestore.rules) en Firebase." : textoError(err)); }
}
$("rsDlg").addEventListener("click", e => { if (e.target.closest("[data-cerrar-dlg]") || e.target === $("rsDlg")) $("rsDlg").close(); });
$("rsCopiar").addEventListener("click", () => { navigator.clipboard?.writeText(`Usuario: ${$("rsUsr").textContent}\nContraseña temporal: ${$("rsClave").textContent}`); toast("Copiado"); });
// Contraseña inicial fácil de dictar: Socorro + 4 números (la cambian en su primer ingreso).
$("uGen").addEventListener("click", () => { $("uPass").value = "Socorro" + String(crypto.getRandomValues(new Uint32Array(1))[0] % 9000 + 1000); });
/* ----- solicitudes de cambio de sucursal (las pide la química, las resuelve el administrador) ----- */
function solicitudesSucursal() { return S.usuarios.filter(u => u.solicitudSucursal?.estado === "pendiente"); }
function pintarSolSucursal() {
  const sol = solicitudesSucursal();
  $("sCard").hidden = !sol.length;
  $("sLista").innerHTML = sol.map(u => `<div class="sol" data-uid="${esc(u.uid)}">
      <div class="p"><b>${esc(u.nombre || u.usuario)}</b><code>${esc(u.usuario)}</code></div>
      <div><span class="muted">De</span> <b>${esc(corto(u.farmacia))}</b> <span class="muted">→ a</span> <b>${esc(corto(u.solicitudSucursal.farmacia))}</b>
        <div class="muted">${esc(u.solicitudSucursal.motivo || "Sin motivo")}</div><small class="muted">${fmtF(u.solicitudSucursal.fecha)}</small></div>
      <div class="acc"><div class="botones"><button class="btn sm verde" type="button" data-s-ok>Aprobar cambio</button><button class="btn sm" type="button" data-s-no>Rechazar</button></div></div>
    </div>`).join("");
}
$("sLista").addEventListener("click", async e => {
  const caja = e.target.closest("[data-uid]"); if (!caja) return;
  const u = S.usuarios.find(x => x.uid === caja.dataset.uid), ok = !!e.target.closest("[data-s-ok]");
  if (!ok && !e.target.closest("[data-s-no]")) return;
  const resuelta = { ...u.solicitudSucursal, estado: ok ? "aprobada" : "rechazada", respondio: S.perfil.nombre || S.perfil.usuario, fechaRespuesta: serverTimestamp() };
  try {
    await setDoc(doc(db, "usuarios", u.uid), ok ? { farmacia: u.solicitudSucursal.farmacia, solicitudSucursal: resuelta } : { solicitudSucursal: resuelta }, { merge: true });
    toast(ok ? `${u.nombre || u.usuario} ahora está en ${corto(u.solicitudSucursal.farmacia)}` : "Solicitud rechazada");
  } catch (err) { toast(textoError(err)); }
});

/* ----- crear varios usuarios: una línea por usuario "usuario - ALMACEN - contraseña" ----- */
function leerLote() {
  const existentes = new Set(S.usuarios.map(u => u.usuario)), vistos = new Set();
  return $("lTxt").value.split(/\n/).map(l => l.trim()).filter(Boolean).map(linea => {
    const [u = "", f = "", c = ""] = linea.split(/\s*[,;\t|]\s*|\s+-\s+/);
    const usuario = u.toLowerCase(), F = f.trim().toUpperCase().replace(/\s+/g, " ");
    const farmacia = FARMACIAS.find(x => [x, visible(x)].some(n => n === F || n === "ALMACEN " + F)) || "";
    const problema = !/^[a-z0-9._-]{3,30}$/.test(usuario) ? "Usuario inválido (3 a 30 letras o números, sin espacios)"
      : !farmacia ? `Sucursal no reconocida: "${f}"`
      : c.length < 6 ? "La contraseña debe tener al menos 6 caracteres"
      : existentes.has(usuario) ? "Ya existe"
      : vistos.has(usuario) ? "Repetido en la lista" : "";
    vistos.add(usuario);
    return { usuario, farmacia, clave: c, estado: problema || "Listo para crear", ok: !problema };
  });
}
function pintarLote(filas) {
  $("lTabla").innerHTML = `<thead><tr><th>Usuario</th><th>Sucursal</th><th>Contraseña inicial</th><th>Estado</th></tr></thead><tbody>` +
    filas.map(f => `<tr><td class="f">${esc(f.usuario)}</td><td>${esc(f.farmacia ? corto(f.farmacia) : "–")}</td><td class="f">${esc(f.clave)}</td>
      <td><span class="tag ${f.creado ? "t-ok" : f.ok ? "t-pend" : "t-rech"}">${esc(f.estado)}</span></td></tr>`).join("") + "</tbody>";
  const n = filas.filter(f => f.ok && !f.creado).length;
  $("lCrear").hidden = !n; $("lCrear").textContent = `Crear ${n} usuario${n === 1 ? "" : "s"}`;
}
$("lRevisar").addEventListener("click", () => { S.lote = leerLote(); pintarLote(S.lote); msg("lMsg", S.lote.length ? "" : "Pega la lista primero.", !S.lote.length); });
$("lCrear").addEventListener("click", async () => {
  const filas = (S.lote || []).filter(f => f.ok && !f.creado); if (!filas.length) return;
  $("lCrear").disabled = $("lRevisar").disabled = true;
  // Una segunda conexión crea los usuarios sin cerrar tu sesión.
  const app2 = initializeApp(firebaseConfig, "lote-" + Date.now()), auth2 = getAuth(app2);
  let hechos = 0;
  for (const f of filas) {
    f.estado = "Creando…"; pintarLote(S.lote);
    try {
      const cred = await createUserWithEmailAndPassword(auth2, `${f.usuario}@${DOMINIO}`, f.clave);
      await setDoc(doc(db, "usuarios", cred.user.uid), { usuario: f.usuario, nombre: "", rol: "quimico", farmacia: f.farmacia, activo: true, cambiarClave: true });
      f.creado = true; f.estado = "Creado"; hechos++;
    } catch (err) {
      f.ok = false;
      f.estado = err?.code === "auth/email-already-in-use" ? "Ya existe en Authentication" : textoError(err);
    }
  }
  await signOut(auth2).catch(() => {});
  pintarLote(S.lote);
  msg("lMsg", `Se crearon ${hechos} de ${filas.length} usuarios.` + (hechos < filas.length ? " Revisa los que quedaron en rojo." : " Entrega a cada una su usuario y contraseña inicial."), hechos < filas.length);
  $("lCrear").disabled = $("lRevisar").disabled = false;
});

$("fUsr").addEventListener("submit", async e => {
  e.preventDefault();
  const usuario = $("uUsr").value.trim().toLowerCase(), rol = $("uRolSel").value;
  const farmacia = rol === "quimico" ? $("uFarm").value : "";
  if (S.usuarios.some(u => u.usuario === usuario)) return msg("uMsg", "Ese usuario ya existe.", true);
  $("uBtn").disabled = true; msg("uMsg", "Creando…");
  // Una segunda conexión crea el usuario sin cerrar tu sesión.
  const app2 = initializeApp(firebaseConfig, "crear-" + Date.now()), auth2 = getAuth(app2);
  try {
    const cred = await createUserWithEmailAndPassword(auth2, `${usuario}@${DOMINIO}`, $("uPass").value);
    await setDoc(doc(db, "usuarios", cred.user.uid), { usuario, nombre: $("uNom").value.trim(), rol, farmacia, activo: true, cambiarClave: true, vistas: vistasDe($("uVistas")) });
    await signOut(auth2);
    msg("uMsg", `Usuario "${usuario}" creado con la contraseña inicial "${$("uPass").value}". Entrégasela: al ingresar deberá cambiarla.`);
    e.target.reset(); $("uFarm").disabled = false; $("uVistas").innerHTML = chkVistas();
  } catch (err) {
    const t = err?.code === "auth/email-already-in-use" ? "Ese usuario ya existe en Authentication."
      : err?.code === "auth/weak-password" ? "La contraseña debe tener al menos 6 caracteres." : textoError(err);
    msg("uMsg", t, true);
  } finally { $("uBtn").disabled = false; }
});

/* ===================== faltantes de droguería (vista para colaboradores y el administrador) ===================== */
// La lista la publica el administrador desde Atención a sucursales (faltantes/actual); cada respuesta es un
// documento en faltantes_estado/{código}.
const ESTADOS_F = [
  { id: "descontinuado", letra: "A", txt: "Descontinuado" },
  { id: "agotado", letra: "B", txt: "Agotado en laboratorio" },
  { id: "transito", letra: "C", txt: "En tránsito" },
  { id: "pendiente", letra: "D", txt: "Pendiente de solicitud" },
  { id: "alternativa", letra: "E", txt: "Existe otro medicamento" }];
const PLAZOS = [["1s", "1 semana", 7], ["2s", "2 semanas", 14], ["1m", "1 mes", 30], ["2m", "2 meses", 60], ["3m", "3 meses", 90], ["otra", "Otra fecha", 0]];
S.falt = null; S.fEst = new Map(); S.fFil = { est: "sin", lab: "", suc: "", q: "" }; S.fAbierto = null; S.fAlt = []; S.fMostrar = 100;
// Una respuesta con fecha (agotado hasta / llega el) vence si pasó la fecha y el producto sigue faltando:
// vuelve a "Sin responder" mostrando lo que se había respondido.
const vencida = e => { const h = hoyISO(); return !!e && ((e.estado === "agotado" && e.hasta && e.hasta < h) || (e.estado === "transito" && e.llega && e.llega < h)); };
const estVig = c => { const e = S.fEst.get(c); return e && !vencida(e) ? e : null; };
// quién respondió en Faltantes (nombre del usuario) en lugar de decir solo «droguería»
const quienDrog = e => (e?.porNombre || "").trim() || "Droguería";
const quienEnl = enl => quienDrog(estVig(String(enl || "").split(/\s*-\s*|,/)[0].trim()));
const faltSinResp = () => (S.falt?.items || []).filter(i => !estVig(i.c)).length;
function escucharFalt() {
  if (S.faltSubs) return; S.faltSubs = true;
  S.subs.push(onSnapshot(doc(db, "faltantes", "actual"), sn => { S.falt = sn.exists() ? sn.data() : { items: [] }; pintarNav(); if (S.vista === "vFalt") pintarFalt(); },
    e => { S.faltSubs = false; avisar(e); }));
  S.subs.push(onSnapshot(collection(db, "faltantes_estado"), sn => { S.fEst = new Map(sn.docs.map(d => [d.id, d.data()])); pintarNav(); if (S.vista === "vFalt" && !S.fAbierto) pintarFalt(); },
    () => { S.faltSubs = false; }));
}
const sumarDias = n => { const d = new Date(); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
const fDia = v => v ? new Date(v + "T12:00:00").toLocaleDateString("es-PE", { day: "2-digit", month: "2-digit", year: "numeric" }) : "";
function textoEstado(e) {
  if (!e) return "";
  const t = ESTADOS_F.find(x => x.id === e.estado)?.txt || e.estado;
  return e.estado === "agotado" && e.hasta ? `${t} hasta el ${fDia(e.hasta)}`
    : e.estado === "transito" && e.llega ? `${t} · llega el ${fDia(e.llega)}`
    : e.estado === "alternativa" ? `${t}: ${(e.alternativas || []).map(a => `${a.c} ${a.n}`).join(" / ")}`
    : e.estado === "descontinuado" && e.alternativas?.length ? `${t} · lo reemplaza: ${e.alternativas.map(a => `${a.c} ${a.n}`).join(" / ")}` : t;
}
// Solo el administrador: genera y publica la lista con los datos de la proyección (abre en segundo plano el
// módulo Atención a sucursales, que es el que la calcula).
async function generarFalt() {
  if (!esAdmin() || S.fGenerando) return; S.fGenerando = true;
  $("fsGenBtn").disabled = true; $("fsGenMsg").textContent = "Calculando con los datos de la proyección… (puede tardar un minuto)";
  try {
    if (!$("sucFrame").src) $("sucFrame").src = "proyeccion.html?solo=suc&v=" + VERSION_PROY;
    let w = null;
    for (let i = 0; i < 120 && !(w = $("sucFrame").contentWindow)?.publicarFaltantes; i++) await new Promise(r => setTimeout(r, 500));
    const r = w?.publicarFaltantes ? await w.publicarFaltantes() : { ok: false, error: "no se pudo abrir Atención a sucursales" };
    $("fsGenMsg").textContent = r.ok ? `Lista publicada: ${nf(r.n)} productos.` : "No se pudo: " + r.error;
    // se lee de nuevo y se vuelve a escuchar, por si la conexión en vivo se había cortado
    if (r.ok) { const sn = await getDoc(doc(db, "faltantes", "actual")); S.falt = sn.exists() ? sn.data() : { items: [] }; S.faltSubs = false; escucharFalt(); pintarNav(); pintarFalt(); }
  } catch (e) { $("fsGenMsg").textContent = "No se pudo: " + (e.message || e); }
  finally { S.fGenerando = false; $("fsGenBtn").disabled = false; }
}
$("fsGenBtn").addEventListener("click", generarFalt);
function pintarFalt() {
  const F = S.falt, items = F?.items || [], f = S.fFil;
  $("fsGen").hidden = !esAdmin();
  // si aún no hay lista, el administrador la genera al abrir esta vista
  if (esAdmin() && S.falt && !F?.publicado && !S.fAutoGen) { S.fAutoGen = true; generarFalt(); }
  $("fsSub").textContent = F?.publicado
    ? `Productos en 0 en droguería que piden las sucursales para ${F.C} días + ${F.Sg} de seguridad (datos al ${fmtF(F.corte)}, lista del ${new Date(F.publicado).toLocaleString("es-PE", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}). Primero los que faltan en más sucursales y en más cantidad.`
    : "Aún no hay lista publicada. Abastecimiento la publica desde Atención a sucursales.";
  // conteos por estado
  const cuenta = { sin: 0, todos: items.length }; for (const x of ESTADOS_F) cuenta[x.id] = 0;
  for (const i of items) { const e = estVig(i.c); cuenta[e ? e.estado : "sin"]++; }
  const opc = [["sin", "Sin responder"], ...ESTADOS_F.map(x => [x.id, `${x.letra}. ${x.txt}`]), ["todos", "Todos"]];
  $("fsChips").innerHTML = opc.map(([id, t]) => `<button type="button" class="fs-chip ${id}" data-est="${id}" aria-pressed="${f.est === id}"><b>${nf(cuenta[id] || 0)}</b><span>${esc(t)}</span></button>`).join("");
  $("fsEst").innerHTML = opc.map(([id, t]) => `<option value="${id}" ${f.est === id ? "selected" : ""}>${esc(t)} (${nf(cuenta[id] || 0)})</option>`).join("");
  const labs = [...new Set(items.map(i => i.l).filter(Boolean))].sort();
  $("fsLab").innerHTML = `<option value="">Todos</option>` + labs.map(l => `<option ${l === f.lab ? "selected" : ""}>${esc(l)}</option>`).join("");
  const sucs = [...new Set(items.flatMap(i => i.s.map(x => x.f)))].sort();
  $("fsSuc").innerHTML = `<option value="">Todas</option>` + sucs.map(x => `<option value="${esc(x)}" ${x === f.suc ? "selected" : ""}>${esc(corto(x))}</option>`).join("");
  const q = norm(f.q).trim();
  const lista = items.filter(i => {
    const e = estVig(i.c);
    if (f.est === "sin" ? e : f.est !== "todos" && e?.estado !== f.est) return false;
    if (f.lab && i.l !== f.lab) return false;
    if (f.suc && !i.s.some(x => x.f === f.suc)) return false;
    return !q || q.split(/\s+/).every(w => norm(i.c + " " + i.n + " " + i.l).includes(w));
  });
  S.fLista = lista;
  const vis = lista.slice(0, S.fMostrar);
  $("fsTit").textContent = `${opc.find(x => x[0] === f.est)?.[1] || ""}: ${nf(lista.length)} productos`;
  $("fsTabla").innerHTML = `<thead><tr><th>Producto</th><th class="at-ojo">Información</th><th>Le falta a</th><th class="der">Total</th><th>Estado</th><th class="der">Acción</th></tr></thead><tbody>` +
    (vis.length ? vis.map(i => {
      const e = estVig(i.c), ev = !e ? S.fEst.get(i.c) : null, ab = S.fAbierto === i.c;
      return `<tr class="${ab ? "abierta" : ""}"><td class="p"><b>${esc(i.c)} - ${esc(i.n)}</b><code>${esc(i.l || "")}</code></td>
        <td class="at-ojo">${i.hv ? `<button type="button" class="at-ibtn" data-finfo="${esc(i.c)}" title="Ver la información de este producto" aria-label="Información de ${esc(i.n)}">${OJO}</button>` : ""}</td>
        <td><div class="fs-sucs"><span class="fs-n">${i.s.length} suc.</span>${i.s.map(x => `<span class="fs-suc">${esc(corto(x.f))} <b>${nf(x.q)}</b></span>`).join("")}</div></td>
        <td class="der"><b>${nf(i.t)}</b></td>
        <td>${e ? `<span class="tag fs-tag ${esc(e.estado)}">${esc(textoEstado(e))}</span><small class="fs-quien">${esc(e.porNombre || "")} · ${fmtF(e.fecha)}${e.comentario ? " · " + esc(e.comentario) : ""}</small>`
          : ev ? `<span class="muted">Sin responder</span><span class="tag fs-tag vencida">Venció: ${esc(textoEstado(ev))}</span><small class="fs-quien">Respondió ${esc(ev.porNombre || "")} · ${fmtF(ev.fecha)}${ev.comentario ? " · " + esc(ev.comentario) : ""} · sigue faltando: vuelve a responder</small>` : '<span class="muted">Sin responder</span>'}</td>
        <td class="der"><button class="btn sm${e ? "" : " primario"}" type="button" data-resp="${esc(i.c)}">${e ? "Cambiar" : "Responder"}</button></td></tr>`;
    }).join("") : `<tr class="vacia"><td colspan="6">${items.length ? "Nada con estos filtros." : "Sin productos."}</td></tr>`) + "</tbody>";
  ventanaResp("fsDlg", S.fAbierto && (() => { const i = (S.falt?.items || []).find(x => x.c === S.fAbierto); if (!i) return "";
    const e = estVig(i.c) || S.fEst.get(i.c); return `<h2>${esc(i.c)} - ${esc(i.n)}</h2><p class="muted">${esc(i.l || "")} · le falta a ${i.s.length} sucursales (${nf(i.t)} cajas)</p>` + formResp(i, e); })());
  $("fsMas").innerHTML = lista.length > vis.length ? `<button class="btn" type="button" id="fsMasBtn">Ver ${Math.min(100, lista.length - vis.length)} más (de ${nf(lista.length)})</button>` : "";
}
// Redondeo de lo que se pide, se atiende y se compra (igual en todos los módulos): hasta ,45 hacia abajo; desde ,46 hacia arriba (3,45 → 3 · 3,46 → 4)
const redPed = x => { if (!(x > 0)) return 0; const e = Math.floor(x + 1e-9); return x - e > 0.45 + 1e-9 ? e + 1 : e; };
const nf = v => Number(v || 0).toLocaleString("es-PE");
// Clasificación de productos (línea, genérico y familia por nombre): la última que se subió desde los reportes «producto por genérico / familia / línea»
// (proy_config/clasificacion → archivo comprimido en proy_blobs); si no hay, la de clasificacion.json de la página.
window.cargarClasificacion = () => window.cargarClasificacion.p || (async () => {
  try {
    const m = await getDoc(doc(db, "proy_config", "clasificacion")), id = m.exists() && m.data().asset;
    if (id) {
      const s = await getDocs(collection(db, "proy_blobs", id, "partes")), t = s.docs.sort((a, b) => a.id - b.id).map(d => d.data().d).join("");
      const bin = Uint8Array.from(atob(t), ch => ch.charCodeAt(0));
      const c = JSON.parse(await new Response(new Blob([bin]).stream().pipeThrough(new DecompressionStream("gzip"))).text());
      return (window.cargarClasificacion.p = Promise.resolve(c), c);
    }
    if (auth.currentUser) window.cargarClasificacion.p = fetch("clasificacion.json").then(r => r.json());
  } catch {}
  return fetch("clasificacion.json").then(r => r.json());   // sin sesión o sin permiso: no se guarda, se reintenta después
})();
// al subir una clasificación nueva: todos los módulos la usan sin recargar
window.ponerClasificacion = c => { window.cargarClasificacion.p = Promise.resolve(c); cargarGenericos.p = null; GEN = null; };
// Genérico de cada producto del catálogo (por nombre): para ofrecer primero los del mismo genérico.
const MAX_ALT = 4;
let GEN = null;
function cargarGenericos() {
  cargarGenericos.p ??= window.cargarClasificacion().then(c => {
    const nomN = x => String(x || "").trim().toUpperCase().replace(/\s+/g, " "), g = { de: new Map(), por: new Map() };
    for (const p of S.catalogo) {
      // laboratorio de los productos que no lo traen en el catálogo: la sigla de la clasificación y su nombre
      if (!p.ln) { const x = c.p[nomN(p.n)], sg = (c.pc || {})[p.c] || (x && (c.l || [])[x[3]]); if (sg) { p.l = sg; p.ln = (c.labs || {})[sg] || sg; p.k = norm([p.c, p.n, p.l, p.ln].join(" ")); } }
      const a = c.p[nomN(p.n)], ge = a && c.g[a[1]]; if (!ge) continue;
      g.de.set(p.c, ge); if (!g.por.has(ge)) g.por.set(ge, []); g.por.get(ge).push(p);
    }
    g.nom = n => { const x = c.p[nomN(n)]; return (x && c.g[x[1]]) || ""; };
    g.lin = n => { const x = n && c.p[nomN(n)]; return (x && c.t[x[0]]) || ""; };   // por el nombre, si el código no está en el catálogo
    GEN = g;
  }).catch(() => { GEN = { de: new Map(), por: new Map(), nom: () => "", lin: () => "" }; }).then(() => { if (S.fAbierto) pintarFalt(); });
  return cargarGenericos.p;
}
const genDe = i => i?.ge || GEN?.de.get(i?.c) || GEN?.nom(i?.n) || "";
// buscador del listado general (todos los medicamentos): primero los del mismo genérico
function resBusqueda(i, texto, fuera, attr) {
  if (!texto.trim()) return "";
  const ge = genDe(i), q = norm(texto).trim().split(/\s+/);
  const deGen = ge && GEN ? (GEN.por.get(ge) || []).filter(p => q.every(w => p.k.includes(w))) : [];
  const r = [...new Set([...buscarCat(texto), ...deGen])].filter(p => p.c !== i.c && !fuera(p)).slice(0, 15);
  return r.length ? r.map(p => `<button type="button" ${attr}="${esc(p.c)}"><b>${esc(p.c)}</b> ${esc(p.n)}${p.ln ? ` <small>${esc(p.ln)}</small>` : ""}${ge && GEN?.de.get(p.c) === ge ? ' <span class="tag t-ok">mismo genérico</span>' : ""}</button>`).join("")
    : '<small class="muted" style="padding:8px;display:block">No se encontró ningún medicamento con ese código o nombre.</small>';
}
// sin genérico conocido: los de nombre parecido (las dos primeras palabras del nombre)
const parecidos = i => { const w = norm(i?.n).replace(/[^A-Z0-9 ]+/g, " ").split(/\s+/).filter(x => x.length > 2).slice(0, 2); return w.length ? S.catalogo.filter(p => p.c !== i.c && w.every(x => p.k.includes(x))).slice(0, 30) : []; };
function formResp(i, e) {
  const st = S.fForm || {};
  const est = st.estado ?? e?.estado ?? "";
  const plazo = st.plazo ?? (e?.plazo || "1m");
  const alts = S.fAlt;
  return `<div class="fs-form" data-c="${esc(i.c)}">
    <fieldset><legend>¿Qué pasa con este producto?</legend><div class="pills fs-pills">${ESTADOS_F.map(x => `<label class="${x.id}"><input type="radio" name="fsEstado" value="${x.id}" ${est === x.id ? "checked" : ""}>${x.letra}. ${esc(x.txt)}</label>`).join("")}</div></fieldset>
    ${est === "agotado" ? `<div class="campo"><span class="lbl">¿Hasta cuándo?</span><div class="pills verde fs-plazos">${PLAZOS.map(([id, t]) => `<label><input type="radio" name="fsPlazo" value="${id}" ${plazo === id ? "checked" : ""}>${t}</label>`).join("")}</div>
      ${plazo === "otra" ? `<input type="date" id="fsHasta" value="${esc(st.hasta ?? e?.hasta ?? "")}" min="${hoyISO()}" max="2100-12-31">` : `<small class="ayuda">Hasta el ${fDia(sumarDias(PLAZOS.find(p => p[0] === plazo)?.[2] || 30))}</small>`}</div>` : ""}
    ${est === "transito" ? `<div class="campo"><label for="fsLlega">Fecha estimada de llegada (opcional)</label><input type="date" id="fsLlega" value="${esc(st.llega ?? e?.llega ?? "")}" min="2020-01-01" max="2100-12-31"></div>` : ""}
    ${est === "alternativa" ? formAlt(i, alts) : est === "descontinuado" ? formAlt(i, alts, true) : ""}
    <div class="campo"><label for="fsCom">Comentario (opcional)</label><input id="fsCom" maxlength="200" value="${esc(st.comentario ?? e?.comentario ?? "")}" placeholder="Ej. proveedor confirma reposición"></div>
    <div class="msg" id="fsMsg" hidden></div>
    <div class="botones-fila"><button class="btn sm primario" type="button" data-guardar-f>Guardar</button>${e ? '<button class="btn sm" type="button" data-borrar-f>Quitar respuesta</button>' : ""}<button class="btn sm" type="button" data-cerrar-f>Cancelar</button></div>
  </div>`;
}
function formAlt(i, alts, opcional) {
  const ge = genDe(i), mismos = (ge && GEN ? (GEN.por.get(ge) || []) : GEN ? parecidos(i) : []).filter(p => p.c !== i.c && !alts.some(a => a.c === p.c));
  return `<div class="campo buscador"><span class="lbl">${opcional ? "¿Lo reemplaza otro medicamento? (opcional; si no hay, déjalo vacío)" : "Medicamentos que lo reemplazan"} (hasta ${MAX_ALT}) · elegidos ${alts.length} de ${MAX_ALT}</span>
    <div class="fs-alts">${alts.map((a, k) => `<span class="fs-alt">${esc(a.c)} - ${esc(a.n)} <button type="button" class="enlace" data-quitar-alt="${k}">Quitar</button></span>`).join("")}</div>
    ${alts.length < MAX_ALT ? `<div class="fs-mismo"><b>${ge ? `Del mismo genérico: ${esc(ge)}` : "De nombre parecido (no se conoce su genérico)"}</b>
        ${!GEN ? '<small class="muted">Cargando…</small>'
          : mismos.length ? `<div class="fs-mismo-lista">${mismos.map(p => `<button type="button" data-alt="${esc(p.c)}"><b>${esc(p.c)}</b> ${esc(p.n)}${p.ln || p.l ? ` <small>${esc(p.ln || p.l)}</small>` : ""}</button>`).join("")}</div>`
          : '<small class="muted">No hay otros parecidos en el listado: búscalo abajo.</small>'}</div>
      <label for="fsBus">¿No está? Búscalo en el listado general</label>
      <input id="fsBus" type="search" autocomplete="off" placeholder="Código o nombre del otro medicamento" value="${esc(S.fBus || "")}"><div class="resultados" id="fsRes" ${S.fBus ? "" : "hidden"}>${resBusqueda(i, S.fBus || "", p => alts.some(a => a.c === p.c), "data-alt")}</div>` : ""}</div>`;
}
function leerForm() {
  const g = n => document.querySelector(`input[name="${n}"]:checked`)?.value;
  S.fForm = { ...S.fForm, estado: g("fsEstado") ?? S.fForm?.estado, plazo: g("fsPlazo") ?? S.fForm?.plazo,
    hasta: $("fsHasta")?.value ?? S.fForm?.hasta, llega: $("fsLlega")?.value ?? S.fForm?.llega, comentario: $("fsCom")?.value ?? S.fForm?.comentario };
}
function abrirResp(c) {
  if (S.fAbierto === c) { S.fAbierto = null; S.fForm = null; return pintarFalt(); }
  const e = S.fEst.get(c); S.fAbierto = c; S.fForm = null; S.fBus = ""; S.fAlt = (e?.alternativas || []).slice(0, MAX_ALT);
  cargarGenericos(); pintarFalt();
}
$("fsChips").addEventListener("click", ev => { const b = ev.target.closest("[data-est]"); if (b) { S.fFil.est = b.dataset.est; S.fMostrar = 100; pintarFalt(); } });
$("fsEst").addEventListener("change", ev => { S.fFil.est = ev.target.value; S.fMostrar = 100; pintarFalt(); });
$("fsLab").addEventListener("change", ev => { S.fFil.lab = ev.target.value; pintarFalt(); });
$("fsSuc").addEventListener("change", ev => { S.fFil.suc = ev.target.value; pintarFalt(); });
$("fsQ").addEventListener("input", ev => { S.fFil.q = ev.target.value; pintarFalt(); });
$("fsMas").addEventListener("click", ev => { if (ev.target.closest("#fsMasBtn")) { S.fMostrar += 100; pintarFalt(); } });
["fsTabla", "fsDlg"].forEach(t => $(t).addEventListener("change", ev => {
  if (ev.target.name === "fsEstado" || ev.target.name === "fsPlazo") { leerForm(); pintarFalt(); }
}));
["fsTabla", "fsDlg"].forEach(t => $(t).addEventListener("input", ev => {
  if (ev.target.id !== "fsBus") return;
  S.fBus = ev.target.value;
  const i = (S.falt?.items || []).find(x => x.c === S.fAbierto) || { c: S.fAbierto }, box = $("fsRes");
  box.innerHTML = resBusqueda(i, S.fBus, p => S.fAlt.some(a => a.c === p.c), "data-alt"); box.hidden = !S.fBus.trim();
}));
["fsTabla", "fsDlg"].forEach(t => $(t).addEventListener("click", async ev => {
  const r = ev.target.closest("[data-resp]"); if (r) return abrirResp(r.dataset.resp);
  const a = ev.target.closest("[data-alt]");
  if (a) { const p = S.catIdx.get(a.dataset.alt); if (p && S.fAlt.length < MAX_ALT) S.fAlt.push({ c: p.c, n: p.n }); S.fBus = ""; leerForm(); pintarFalt(); $("fsBus")?.focus(); return; }
  const q = ev.target.closest("[data-quitar-alt]"); if (q) { S.fAlt.splice(+q.dataset.quitarAlt, 1); leerForm(); return pintarFalt(); }
  if (ev.target.closest("[data-cerrar-f]")) { S.fAbierto = null; S.fForm = null; return pintarFalt(); }
  const c = S.fAbierto; if (!c) return;
  if (ev.target.closest("[data-borrar-f]")) {
    try { await deleteDoc(doc(db, "faltantes_estado", c)); S.fAbierto = null; S.fForm = null; toast("Respuesta quitada"); pintarFalt(); }
    catch (err) { msg("fsMsg", textoError(err), true); }
    return;
  }
  if (!ev.target.closest("[data-guardar-f]")) return;
  leerForm(); const f = S.fForm || {}, prev = S.fEst.get(c) || {};
  const estado = f.estado ?? prev.estado;
  if (!estado) return msg("fsMsg", "Elige una opción (A a E).", true);
  const item = (S.falt?.items || []).find(i => i.c === c) || {};
  const d = { codpro: c, producto: item.n || "", laboratorio: item.l || "", estado, comentario: (f.comentario ?? prev.comentario ?? "").trim(),
    porUid: S.perfil.uid, porNombre: S.perfil.nombre || S.perfil.usuario, fecha: serverTimestamp() };
  if (estado === "agotado") {
    const plazo = f.plazo ?? prev.plazo ?? "1m";
    d.plazo = plazo; d.hasta = plazo === "otra" ? (f.hasta ?? prev.hasta ?? "") : sumarDias(PLAZOS.find(p => p[0] === plazo)?.[2] || 30);
    if (!d.hasta) return msg("fsMsg", "Elige la fecha hasta la que estará agotado.", true);
  }
  if (estado === "transito") d.llega = f.llega ?? prev.llega ?? "";
  if (estado === "descontinuado" && S.fAlt.length) d.alternativas = S.fAlt.slice(0, MAX_ALT);
  if (estado === "alternativa") { if (!S.fAlt.length) return msg("fsMsg", `Elige el medicamento que lo reemplaza (hasta ${MAX_ALT}).`, true); d.alternativas = S.fAlt.slice(0, MAX_ALT); }
  try { await setDoc(doc(db, "faltantes_estado", c), d); S.fAbierto = null; S.fForm = null; toast("Respuesta guardada"); pintarFalt(); }
  catch (err) { msg("fsMsg", textoError(err), true); }
}));
$("fsXls").addEventListener("click", () => {
  const filas = [["Código", "Producto", "Laboratorio", "N° sucursales", "Total cajas", "Le falta a", "Estado", "Detalle", "Comentario", "Respondió", "Fecha"],
    ...(S.fLista || []).map(i => { const e = estVig(i.c);
      return [i.c, i.n, i.l, i.s.length, i.t, i.s.map(x => `${corto(x.f)} ${x.q}`).join(" / "), e ? ESTADOS_F.find(x => x.id === e.estado)?.txt : "Sin responder",
        e ? textoEstado(e) : "", e?.comentario || "", e?.porNombre || "", e ? fmtF(e.fecha) : ""]; })];
  const t = filas.map(f => f.map(v => { const x = String(v ?? ""); return /[;"\n]/.test(x) ? '"' + x.replace(/"/g, '""') + '"' : x; }).join(";")).join("\r\n");
  const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob(["\ufeff" + t], { type: "text/csv;charset=utf-8" }));
  a.download = `faltantes_drogueria_${hoyISO()}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
});

/* ===================== lo que me van a atender (por sucursal; módulo de prueba) ===================== */
// Lo publica el administrador desde Atención a sucursales en atencion/{SUCURSAL}. El químico ve la de su sucursal;
// el administrador elige cuál ver.
S.aten = null; S.atSuc = null; S.atVer = ""; S.atQ = "";
function escucharAten() {
  const suc = esAdmin() ? (S.atSuc || FARMACIAS[0]) : miFarm();
  if (S.atSubSuc === suc) return;
  S.atUnsub?.(); S.atSubSuc = suc; S.aten = null;
  S.atUnsub = onSnapshot(doc(db, "atencion", suc), sn => { S.aten = sn.exists() ? sn.data() : { items: [] }; normAten(S.aten); cargarStkSuc(suc, S.aten.publicado); if (S.vista === "vAten") pintarAten(); },
    e => { S.atSubSuc = null; avisar(e); });
  // respuestas del químico por producto (atencion_resp/{SUCURSAL}__{codpro})
  S.atResp = new Map(); S.atRespUnsub?.();
  S.atRespUnsub = onSnapshot(query(collection(db, "atencion_resp"), where("suc", "==", suc)), sn => {
    S.atResp = new Map(sn.docs.map(d => [d.data().codpro, d.data()])); if (S.vista === "vAten") pintarAten();
  }, e => avisar(e));
  // lo que el administrador decide que vea la sucursal (aten_vis/{SUCURSAL}): tipos visibles y productos ocultos o mostrados aparte
  // comunicados «gestionado por droguería» (gestion/{código}), en vivo
  if (!S.gestSub) { S.gestSub = true; S.subs.push(onSnapshot(collection(db, "gestion"), sn => { S.gest = new Map(sn.docs.map(d => [d.id, d.data()])); if (S.vista === "vAten") pintarAten(); }, () => { S.gestSub = false; })); }
  S.atVis = null; S.atVisUnsub?.();
  S.atVisUnsub = onSnapshot(doc(db, "aten_vis", suc), sn => { S.atVis = sn.exists() ? sn.data() : null; if (S.vista === "vAten") pintarAten(); }, () => { S.atVis = null; });
  S.subs.push(() => S.atUnsub?.(), () => S.atRespUnsub?.(), () => S.atVisUnsub?.());
  // lo que respondió droguería en Faltantes (descontinuado, agotado, en tránsito…), para verlo en cada producto
  if (!S.faltSubs && !S.fEstAten) { S.fEstAten = true;
    S.subs.push(onSnapshot(collection(db, "faltantes_estado"), sn => { S.fEst = new Map(sn.docs.map(d => [d.id, d.data()])); if (S.vista === "vAten" && !S.atEdit) pintarAten(); },
      () => { S.fEstAten = false; })); }
}
// la venta por mes (hv) y el pronóstico (pr) llegan como texto «1.5,2,0,…» (pesan menos); si hay menos meses que la
// cabecera (se guardó solo un año), se completan adelante con vacíos para que coincidan con sus meses
function normAten(A) {
  const arr = v => typeof v === "string" ? (v ? v.split(",").map(x => x === "" ? null : +x) : []) : v || [];
  for (const i of A.items || []) {
    i.hv = arr(i.hv); i.pr = arr(i.pr);
    const n = (A.meses || []).length; if (i.hv.length && i.hv.length < n) i.hv = [...Array(n - i.hv.length).fill(null), ...i.hv];
    if (!i.hv.length) i.hv = null;
  }
}
const tagDrog = i => { const e = estVig(i.c); if (!e) return "";
  // el stock que tiene la sucursal del medicamento que indicó droguería
  const alts = (e.alternativas || []).map(a => tagStock(i, a.c, `${a.c} ${a.n}: `)).join("");
  return `<span class="tag fs-tag ${esc(e.estado)} at-drog" title="${esc((e.porNombre || "") + (e.comentario ? ": " + e.comentario : ""))}">${esc(quienDrog(e))}: ${esc(textoEstado(e))}${e.comentario ? " · " + esc(e.comentario) : ""}</span>${alts}`; };
// Lo que el químico puede responder sobre cada producto que le van a enviar
const RESP_AT = [
  { id: "si_requiere", txt: "Sí se requiere en esta sucursal", clase: "t-ok" },
  { id: "no_requiere", txt: "No se requiere en esta sucursal", clase: "t-rech" },
  { id: "no_se_mueve", txt: "No se mueve", clase: "t-pend", campo: "motivo", ph: "¿Por qué motivo? (obligatorio)" },
  { id: "otro_medicamento", txt: "Se tiene otro medicamento en su cambio", clase: "t-ok", campo: "alt", ph: "Busca el medicamento por código o nombre" },
  { id: "otros", txt: "Otros", clase: "m-otro", campo: "motivo", ph: "Escribe tu comentario (obligatorio)" }];
const puedeResponderAt = () => !esAdmin() && ((S.prev || S.perfil)?.vistas || []).includes("atencion") && !!miFarm();
const textoResp = r => { const o = RESP_AT.find(x => x.id === r.estado); return (o?.txt || r.estado) + (r.alternativa ? ": " + r.alternativa : "") + (r.comentario ? (r.alternativa ? " · " : ": ") + r.comentario : ""); };
// stock y venta diaria de la sucursal (red/stk_SUCURSAL, se publica con la lista) para el medicamento de cambio
async function cargarStkSuc(suc, ver) {
  const k = suc + "|" + (ver || ""); if (S.atStkK === k) return; S.atStkK = k;
  try { const d = await getDoc(doc(db, "red", "stk_" + suc)); S.atStkOk = d.exists(); S.atStk = d.exists() ? d.data().p || {} : {}; } catch { S.atStkOk = false; S.atStk = {}; }
  if (S.vista === "vAten") pintarAten();
}
// cuánto tiene la sucursal del medicamento c (que usa en lugar de i) y, si no le alcanza, cuánto se le enviaría
function stockCambio(i, c, n = 1) {
  const A = S.aten || {}, dias = (A.C || 0) + (A.Sg || 0);
  if (!S.atStk) return { cls: "", txt: "Revisando tu stock…" };
  // si aún no se publicó el stock de la sucursal, se usa el de la red (solo trae los productos de las listas)
  const rx = !S.atStkOk && S.red?.get(c)?.r?.find(x => x.f === A.nombre);
  if (!S.atStkOk && !rx) { if (!S.red && !S.redCargando) cargarRed().then(() => S.vista === "vAten" && pintarAten());
    return { cls: "", txt: S.red ? "Aún no está publicado tu stock de este medicamento: se verá cuando Abastecimiento actualice la lista (al subir el kardex)" : "Revisando tu stock…" }; }
  // el de cambio pasa a cubrir también la venta del original: su venta diaria es la mayor de las dos
  const [st = 0, dA = 0] = rx ? [rx.s || 0, rx.d || 0] : S.atStk[c] || [], d = Math.max(dA, (i?.d || 0) / n), cob = d > 0 ? Math.floor(st / d) : null;
  if (st > 0 && (d <= 0 || st >= d * dias)) return { cls: "t-ok", txt: `✓ Tienes ${fCaja(st)}${cob != null ? ` · te cubre ${nf(cob)} días` : ""} · no necesitas que te envíen` };
  const env = d > 0 ? Math.max(1, redPed(d * dias - st)) : 0;
  return { cls: "t-pend", txt: `${st > 0 ? `Tienes ${fCaja(st)} (te cubre ${nf(cob)} días)` : "✗ No tienes"}${env ? ` · se te enviarán ${nf(env)} para ${A.C} + ${A.Sg} días` : ""}` };
}
const tagStock = (i, c, pre = "", n = 1) => { const x = stockCambio(i, c, n); return `<span class="tag ${x.cls} at-drog">${pre}${esc(x.txt)}</span>`; };
// el producto ya no se le envía: la sucursal usa otro en su cambio, o droguería lo dio por descontinuado o reemplazado
// bloqueo vigente del producto en la sucursal que se mira (o en todas): se aplica en vivo, aunque la lista se haya
// publicado antes de bloquearlo
function bloqAten(i) {
  const suc = esAdmin() ? (S.atSuc || FARMACIAS[0]) : miFarm();
  // niveles: general (kardex) y droguería bloquean en todas las sucursales; el de la sucursal, solo ahí
  const b = S.bloqueos?.get(suc + "__" + i.c) || S.bloqueos?.get("TODAS__" + i.c) || S.bloqueos?.get("DROGUERIA FS__" + i.c) || S.bloqDrog?.get("DROGUERIA FS__" + i.c);
  return b && b.estado === "bloqueado" ? b : null;
}
function noEnvia(i) {
  const r = S.atResp?.get(i.c), e = estVig(i.c), bq = bloqAten(i);
  if (bq) return `bloqueado${bq.farmacia === "TODAS" ? " en todas las farmacias" : ""}${bq.motivo ? " (" + bq.motivo + ")" : ""}`;
  if (r?.estado === "otro_medicamento" && r.altCod) return `usas en su cambio ${r.alternativa || r.altCod}`;
  if (i.rmp) return `${quienDrog(e)} lo reemplaza por ${i.rmp}`;
  if (e?.estado === "descontinuado") return e.alternativas?.length ? `descontinuado; lo reemplaza ${e.alternativas[0].c} ${e.alternativas[0].n} (${quienDrog(e)})` : `descontinuado (${quienDrog(e)})`;
  return "";
}
function celdaResp(i) {
  // el cierre del ingreso de información es para los bloqueos: responder aquí siempre se puede
  const r = S.atResp?.get(i.c), puede = puedeResponderAt();
  const ver = r ? `<span class="tag ${RESP_AT.find(x => x.id === r.estado)?.clase || ""} at-rtag">${esc(textoResp(r))}</span>${r.estado === "otro_medicamento" ? altsResp(r).map((a, k, l) => tagStock(i, a.c, l.length > 1 ? a.c + ": " : "", l.length)).join("") : ""}<small class="muted at-rpor">${esc(r.porNombre || "")} · ${fmtF(r.fecha)}</small>` : "";
  return ver + (puede ? `<button type="button" class="btn sm at-rbtn${r ? "" : " primario"}" data-resp="${esc(i.c)}">${r ? "Cambiar" : "Responder"}</button>` : r ? "" : '<span class="muted">–</span>');
}
// Ventana al centro para responder (faltantes y lo que me van a atender): se arma de nuevo en cada cambio
function ventanaResp(id, html) {
  const d = $(id);
  if (!html) { if (d.open) { d.dataset.cerrando = "1"; d.close(); } return; }
  const foco = document.activeElement?.closest?.("#" + id) ? document.activeElement : null, sel = foco && (foco.id || foco.getAttribute("data-rbus") !== null && "[data-rbus]" || foco.getAttribute("data-rmot") !== null && "[data-rmot]");
  const val = foco?.value, pos = foco?.selectionStart;
  d.querySelector(".resp-c").innerHTML = html;
  if (!d.open) d.showModal();
  if (sel) { const x = d.querySelector(foco.id ? "#" + foco.id : sel); if (x) { x.focus(); if (val != null && x.value === val && pos != null) try { x.setSelectionRange(pos, pos); } catch {} } }
}
["atDlg", "fsDlg"].forEach(id => {
  $(id).addEventListener("close", () => {
    if ($(id).dataset.cerrando) { delete $(id).dataset.cerrando; return; }
    if (id === "atDlg") { S.atEdit = null; S.atForm = null; pintarAten(); } else { S.fAbierto = null; S.fForm = null; pintarFalt(); }
  });
  $(id).addEventListener("click", e => { if (e.target.closest("[data-cerrar-dlg]") || e.target === $(id)) $(id).close(); });
});
function formRespAt(i) {
  const r = S.atResp?.get(i.c) || {}, e = S.atForm?.estado ?? r.estado ?? "", o = RESP_AT.find(x => x.id === e);
  return `<div class="at-rf" data-rf="${esc(i.c)}">
    <b>¿Qué pasa con este producto en tu sucursal?</b>
    <div class="pills at-ropts">${RESP_AT.map(x => `<label class="${x.id}"><input type="radio" name="atR" value="${x.id}" ${x.id === e ? "checked" : ""}>${esc(x.txt)}</label>`).join("")}</div>
    ${o?.campo === "alt" ? altAt(i, r) : ""}
    ${o?.campo === "motivo" ? `<input class="at-rin" data-rmot placeholder="${esc(o.ph)}" value="${esc(S.atForm?.mot ?? r.comentario ?? "")}">` : ""}
    <div class="at-racc"><button type="button" class="btn primario sm" data-rguardar>Guardar</button><button type="button" class="btn sm" data-rcancelar>Cancelar</button>
      ${r.estado ? `<button type="button" class="btn sm peligro" data-rquitar>Quitar mi respuesta</button>` : ""}<span class="msg error" id="atRMsg" hidden></span></div>
  </div>`;
}
// el medicamento que usa en su cambio: primero los del mismo genérico; si no está, del listado general
// medicamentos que la sucursal usa en su cambio (antes era uno solo: altCod)
const altsResp = r => r?.alts?.length ? r.alts : r?.altCod ? [{ c: r.altCod, n: (r.alternativa || "").replace(/^[^-]*- /, "") }] : [];
const altsForm = r => S.atForm?.alts ?? altsResp(r);
// orden: buscador arriba, lo elegido (con su stock), el comentario y abajo los sugeridos del mismo genérico
function altAt(i, r) {
  const sel = altsForm(r), lleno = sel.length >= MAX_ALT;
  const ge = genDe(i), mismos = (ge && GEN ? (GEN.por.get(ge) || []) : GEN ? parecidos(i) : []).filter(p => p.c !== i.c && !sel.some(a => a.c === p.c));
  return `<div class="campo"><b>¿Qué medicamento(s) usas en su cambio? <small class="muted">(puedes elegir hasta ${MAX_ALT})</small></b></div>
    ${lleno ? "" : `<div class="buscador"><input class="at-rin" data-rbus type="search" autocomplete="off" placeholder="Busca por código o nombre (todos los medicamentos)" value="${esc(S.atBus || "")}"><div class="resultados" id="atRes" ${S.atBus ? "" : "hidden"}>${resBusqueda(i, S.atBus || "", p => sel.some(a => a.c === p.c), "data-ralt-c")}</div></div>`}
    ${sel.length ? `<div class="at-sel">${sel.map((a, k) => `<div class="at-sel-f"><span class="fs-alt"><b>${esc(a.c)} - ${esc(a.n)}</b> <button type="button" class="enlace" data-ralt-quitar="${k}">Quitar</button></span>${tagStock(i, a.c, "", sel.length)}</div>`).join("")}</div>` : ""}
    <input class="at-rin" data-rmot placeholder="Comentario (opcional)" value="${esc(S.atForm?.mot ?? r.comentario ?? "")}">
    ${lleno ? "" : `<div class="fs-mismo"><small class="muted">Sugeridos${ge ? "" : " (de nombre parecido)"}:</small>
      ${!GEN ? '<small class="muted">Cargando…</small>'
        : mismos.length ? `<div class="fs-mismo-lista">${mismos.map(p => `<button type="button" data-ralt-c="${esc(p.c)}"><b>${esc(p.c)}</b> ${esc(p.n)}${p.ln || p.l ? ` <small>${esc(p.ln || p.l)}</small>` : ""}</button>`).join("")}</div>`
        : '<small class="muted">No hay sugeridos: búscalo arriba.</small>'}</div>`}`;
}
const leerAtForm = box => { S.atForm = { ...S.atForm, estado: box.querySelector("[name=atR]:checked")?.value, mot: box.querySelector("[data-rmot]")?.value ?? S.atForm?.mot }; };
async function guardarResp(cod) {
  const i = (S.aten?.items || []).find(x => x.c === cod), box = document.querySelector(`[data-rf="${CSS.escape(cod)}"]`); if (!i || !box) return;
  const estado = box.querySelector("[name=atR]:checked")?.value, o = RESP_AT.find(x => x.id === estado);
  const sel = altsForm(S.atResp?.get(cod));
  const alt = sel.map(a => `${a.c} - ${a.n}`).join(" / "), mot = box.querySelector("[data-rmot]")?.value.trim() || "";
  const err = t => { const m = $("atRMsg"); m.hidden = !t; m.textContent = t; };
  if (!o) return err("Elige una opción.");
  if (o.campo === "alt" && !alt) return err("Elige el medicamento que usas en su cambio.");
  if (o.campo === "motivo" && !mot) return err(o.id === "otros" ? "Escribe tu comentario." : "Escribe el motivo.");
  const suc = miFarm();
  try {
    await setDoc(doc(db, "atencion_resp", `${suc}__${cod}`), { suc, codpro: cod, producto: i.n, laboratorio: i.l || "", estado,
      comentario: mot.slice(0, 300), alternativa: o.campo === "alt" ? alt.slice(0, 400) : "", altCod: o.campo === "alt" ? sel[0].c : "", alts: o.campo === "alt" ? sel.slice(0, MAX_ALT) : [], porUid: S.perfil.uid, porNombre: S.perfil.nombre || S.perfil.usuario, fecha: serverTimestamp() });
    S.atEdit = null; S.atForm = null; toast("Respuesta guardada"); pintarAten();
  } catch (x) { err(textoError(x)); }
}
const fCaja = (v, fr) => { if (!(fr > 1)) return Number(v || 0).toLocaleString("es-PE", { maximumFractionDigits: 1 }); const u = Math.round((v || 0) * fr), e = Math.trunc(u / fr), f = Math.abs(u % fr); return f ? `${nf(e)} / ${f} f` : nf(e); };
const fFecha = iso => iso ? new Date(iso).toLocaleString("es-PE", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "";
function pintarAten() {
  const A = S.aten, suc = esAdmin() ? (S.atSuc || FARMACIAS[0]) : miFarm();
  $("atSucF").hidden = !esAdmin();
  if (esAdmin() && !$("atSuc").options.length) $("atSuc").innerHTML = FARMACIAS.map(f => `<option value="${esc(f)}">${esc(corto(f))}</option>`).join("");
  if (esAdmin()) $("atSuc").value = suc;
  $("atSub").textContent = `Productos que Abastecimiento tiene previsto enviar a ${nombreFarm(suc)}.`;
  if (!A) { $("atFiltro").innerHTML = ""; $("atTabla").innerHTML = `<tbody><tr class="vacia"><td>Cargando…</td></tr></tbody>`; return; }
  if (!A.publicado) { $("atFiltro").innerHTML = '<span class="muted">Aún no hay información publicada para tu sucursal.</span>'; $("atTabla").innerHTML = ""; $("atTit").textContent = "Productos"; return; }
  const hasta = new Date(A.publicado); hasta.setDate(hasta.getDate() + (A.C || 0));
  const fte = A.fte === "motor" ? "pronóstico estadístico de tu sucursal" : `ventas de los últimos ${A.fte} días`;
  $("atFiltro").innerHTML = `<b>Criterio usado por Abastecimiento${A.propio ? " para tu sucursal" : ""}:</b> atender para <b>${A.C} días</b> de venta + <b>${A.Sg} días</b> de seguridad
    · cubre hasta el <b>${hasta.toLocaleDateString("es-PE", { day: "2-digit", month: "2-digit", year: "numeric" })}</b>
    · venta diaria según ${esc(fte)} · ${A.tipos === "todos" ? "todo lo que se vende en la sucursal" : "productos de venta frecuente (tipo A y B lo necesario)"}
    ${(A.items || []).some(i => i.aj) ? "<br>Algunos productos tienen un criterio propio (se indica en la columna Nota)." : ""}
    <br><small class="muted">Datos al ${fmtF(A.corte)} · publicado el ${fFecha(A.publicado)}</small>`;
  const q = norm(S.atQ).trim(), admin = esAdmin(), todos = A.items || [];
  // la sucursal solo ve lo que el administrador dejó visible; el administrador ve todo (lo oculto, en gris)
  const base = admin ? todos : todos.filter(visAten);
  pintarVisAten(todos);
  const lista = base.filter(i => (S.atVer !== "urg" || i.urg) && (S.atVer !== "env" || i.pide > 0)
    && (S.atVer !== "sinr" || !S.atResp?.has(i.c)) && (S.atVer !== "resp" || S.atResp?.has(i.c))
    && (!q || q.split(/\s+/).every(w => norm(i.c + " " + i.n + " " + i.l).includes(w))));
  $("atTit").textContent = `${nf(lista.length)} productos · ${nf(lista.filter(i => i.urg).length)} urgentes`;
  const colCob = i => i.d <= 0 ? "#9e9e9e" : i.cob == null ? "#1e6bb8" : i.cob < A.Sg ? "#d9302c" : i.cob < A.C + A.Sg ? "#e0a030" : "#43a047";
  $("atTabla").innerHTML = `<thead><tr><th>Producto</th><th class="at-ojo">Información</th><th>Tipo</th><th class="der">Cobertura</th><th class="der">Venta diaria</th><th class="der">Tu stock</th><th class="der">Se te enviará</th><th>Nota</th><th>Respuesta de la sucursal</th>${admin ? '<th>¿Lo ve la sucursal?</th>' : ""}</tr></thead><tbody>` +
    (lista.length ? lista.map(i => `<tr${admin && !visAten(i) ? ' class="at-oculto"' : ""}><td class="p"><b>${esc(i.c)} - ${esc(i.n)}</b><code>${esc(i.l)}</code></td>
      <td class="at-ojo">${i.hv ? `<button type="button" class="at-ibtn" data-info="${esc(i.c)}" title="Ver la información de este producto en tu local" aria-label="Información de ${esc(i.n)}">${OJO}</button>` : ""}</td>
      <td><span class="at-cat ${esc(i.cat)}">${esc(i.cat)}</span></td>
      <td class="der"><span class="at-cob" style="background:${colCob(i)}">${i.d <= 0 ? "sin venta" : i.cob == null ? "–" : nf(i.cob) + " días"}</span></td>
      <td class="der">${fCaja(i.d, i.fr)}</td><td class="der">${fCaja(i.st, i.fr)}</td>
      <td class="der">${noEnvia(i) ? '<span class="muted">No</span>' : `<b>${i.pide ? nf(i.pide) : "–"}</b>`}</td>
      <td class="at-nota">${noEnvia(i) ? `<span class="tag t-rech at-drog">No se te envía: ${esc(noEnvia(i))}</span>`
        : `${i.urg ? '<span class="tag t-rech">Urgente</span> ' : ""}${i.pide && i.falta ? `<span class="tag t-pend">${nf(i.falta)} sin stock en droguería</span>` : ""}${(i.de || []).map(x => `<span class="tag t-ok">${nf(x.q)} de ${esc(x.f)}</span>`).join(" ")}${i.cmp ? `<span class="tag t-rech">${nf(i.cmp)} por comprar</span>` : ""}`}${i.cmb ? `<span class="tag t-ok">En cambio de ${esc(i.cmb)}</span>` : ""}${tagDrog(i)}${i.enl ? `<span class="tag t-ok at-drog">Se te envía en lugar de ${esc(i.enl)} (${esc(quienEnl(i.enl))})</span>` : ""}${S.gest?.has(i.c) ? `<span class="tag t-pend at-drog">📢 ${esc(S.gest.get(i.c).nota || "Comunicado de droguería")}</span>` : ""}${i.krv ? `<span class="tag t-pend at-drog">🔁 Se termina lo que queda: ahora se trabaja con ${esc(i.krv)}</span>` : ""}${i.krn ? `<span class="tag t-ok at-drog">🔁 Reemplaza a ${esc(i.krn)}</span>` : ""}${i.aj ? `<small class="at-aj">Criterio propio: ${esc(i.aj)}</small>` : ""}</td>
      <td class="at-resp">${celdaResp(i)}</td>${admin ? `<td>${visAten(i) ? `<button type="button" class="btn sm at-vis" data-atvis="${esc(i.c)}" title="Ocultar este producto a la sucursal">👁 Visible</button>` : `<button type="button" class="btn sm at-vis no" data-atvis="${esc(i.c)}" title="Mostrar este producto a la sucursal">🚫 Oculto</button>`}</td>` : ""}</tr>`).join("")
      : `<tr class="vacia"><td colspan="10">Nada que mostrar.</td></tr>`) + "</tbody>";
  const iEd = S.atEdit && (A.items || []).find(x => x.c === S.atEdit);
  fxAplicar($("atTabla"), "aten", [1], (v, t) => { $("atTit").textContent = `${nf(v)}${v < t ? ` de ${nf(t)}` : ""} productos · ${nf(lista.filter(i => i.urg).length)} urgentes`; });
  ventanaResp("atDlg", iEd ? `<h2>${esc(iEd.c)} - ${esc(iEd.n)}</h2><p class="muted">${esc(iEd.l || "")} · se te enviará ${nf(iEd.pide || 0)}</p>` + formRespAt(iEd) : "");
  pintarLados();
}
$("atVer").addEventListener("change", e => { S.atVer = e.target.value; pintarAten(); });
// 👁 Información del producto en el local: Atributos, Pronóstico y Plan (como Estadística Proyx, pero de su sucursal)
const MESES_C = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
const etM = m => { const [y, mo] = String(m).split("-"); return MESES_C[+mo - 1] + " " + y.slice(2); };
const PATRON_T = { smooth: "Suave (vende parejo)", erratic: "Errático (cantidades muy variables)", intermittent: "Intermitente (meses sin venta)", lumpy: "Irregular" };
const NOM_TIPO = { A: "Venta mensual", B: "Venta cada 2 meses", C: "Venta cada 4 meses", D: "Ventas al año", E: "Sin venta" };
const OJO = `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M1.5 12S5.5 4.5 12 4.5 22.5 12 22.5 12 18.5 19.5 12 19.5 1.5 12 1.5 12z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><circle cx="12" cy="12" r="4" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="12" r="1.8" fill="currentColor"/></svg>`;
const diasDelMes = m => { const [y, mo] = m.split("-").map(Number); return new Date(y, mo, 0).getDate(); };
// gráfico SVG: barras y líneas sobre los mismos meses
function svgGraf(labels, series, fr) {
  const W = 760, H = 250, L = 34, B = 34, T = 14, n = labels.length, w = (W - L - 8) / n;
  const max = Math.max(1, ...series.flatMap(s => s.data.filter(v => v != null))) * 1.1, y = v => T + (H - T - B) * (1 - v / max);
  let g = "";
  for (let k = 0; k <= 4; k++) { const v = max * k / 4, yy = y(v); g += `<line x1="${L}" x2="${W - 4}" y1="${yy}" y2="${yy}" stroke="#eceff3"/><text x="${L - 4}" y="${yy + 3}" text-anchor="end" font-size="10" fill="#889">${v.toLocaleString("es-PE", { maximumFractionDigits: max < 10 ? 1 : 0 })}</text>`; }
  const barras = series.filter(s => s.tipo === "barra"), nb = barras.length || 1;
  barras.forEach((s, j) => s.data.forEach((v, i) => { if (!v) return; const bw = (w - 6) / nb, x = L + i * w + 3 + j * bw;
    g += `<rect x="${x}" y="${y(v)}" width="${bw - 1}" height="${y(0) - y(v)}" rx="2" fill="${s.color}"><title>${etM(labels[i])} · ${s.nombre}: ${fCaja(v, fr)}</title></rect>`; }));
  series.filter(s => s.tipo === "linea").forEach(s => {
    let d = "", pts = ""; s.data.forEach((v, i) => { if (v == null) return; const x = L + i * w + w / 2; d += (d && s.data[i - 1] != null ? "L" : "M") + x + " " + y(v) + " ";
      pts += `<circle cx="${x}" cy="${y(v)}" r="2.6" fill="${s.color}"><title>${etM(labels[i])} · ${s.nombre}: ${fCaja(v, fr)}</title></circle>`; });
    g += `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="2.4"/>${s.puntos === false ? "" : pts}`; });
  labels.forEach((m, i) => { if (n > 14 && i % 2) return; g += `<text x="${L + i * w + w / 2}" y="${H - 14}" text-anchor="middle" font-size="10" fill="#667">${etM(m)}</text>`; });
  return `<svg viewBox="0 0 ${W} ${H}" class="at-graf" role="img">${g}</svg><div class="at-ley">${series.map(s => `<span><i style="background:${s.color}"></i>${s.nombre}</span>`).join("")}</div>`;
}
// plan de 12 meses del local: cuando el stock baja de la seguridad, se le envía hasta cubrir días + seguridad
function planLocal(i, A) {
  const fm = A.fm || [], filas = []; let ini = i.st;
  fm.forEach((m, k) => {
    const dm = diasDelMes(m), dia = k === 0 && A.avDia ? A.avDia : 0, pron = i.pr?.[k] || 0;
    const dem = k === 0 ? Math.max(0, pron - (i.av || 0)) : pron, diaria = pron / dm;
    const seg = diaria * A.Sg, obj = diaria * (A.C + A.Sg);
    let env = 0; if (diaria > 0 && ini - dem < seg) env = redPed(obj - (ini - dem));
    const fin = Math.max(0, ini - dem + env);
    filas.push({ m, obj, seg, ini, dem, env, fin }); ini = fin;
  });
  return filas;
}
S.atTab = "atr";
// src: "aten" (lo de una sucursal) o "falt" (faltantes de droguería, toda la empresa)
function abrirInfo(c, src = "aten") { S.atInfoC = c; S.infoSrc = src; S.atTab = "atr"; pintarInfo(); $("atInfo").showModal(); }
// el producto en toda la red (red/meta y red/p0, p1…), se lee una vez
async function cargarRed() {
  if (S.red || S.redCargando) return; S.redCargando = true;
  try {
    const m = await getDoc(doc(db, "red", "meta")), n = m.exists() ? m.data().n || 0 : 0, red = new Map();
    for (let k = 0; k < n; k++) { const d = await getDoc(doc(db, "red", "p" + k)); if (d.exists()) for (const [c, v] of Object.entries(d.data().p || {})) red.set(c, v); }
    S.red = red; S.redErr = n ? "" : "Aún no hay información de la red publicada.";
  } catch (e) { S.redErr = textoError(e); S.red = new Map(); }
  S.redCargando = false; if ($("atInfo").open) pintarInfo();
}
function pintarInfo() {
  const falt = S.infoSrc === "falt", A = falt ? S.falt : S.aten, i = (A?.items || []).find(x => x.c === S.atInfoC); if (!i) return;
  const donde = falt ? "toda la empresa" : "tu local";
  const fila = (k, v) => `<tr><th>${k}</th><td>${v}</td></tr>`, hv = i.hv || [], meses = A.meses || [], fm = A.fm || [];
  const conV = hv.slice(-12).filter(v => v > 0).length, nec = i.nec, seg = i.d * A.Sg, enC = Math.max(0, i.st - i.d * A.C);
  const estado = nec > 0 ? Math.max(0, Math.min(1, Math.min(i.st, enC) / nec)) : 1, colE = estado >= 1 ? "#1a7f37" : estado >= .5 ? "#e0a030" : "#d9302c";
  const tope = Math.max(nec, i.st, 1) * 1.15, yy = v => 100 - Math.max(0, Math.min(v, tope)) / tope * 100;
  const tabs = falt ? [["atr", "Atributos"], ["pron", "Pronóstico"], ["red", "En la red"]] : [["atr", "Atributos"], ["pron", "Pronóstico"], ["plan", "Plan"], ["red", "En la red"]];
  let cuerpo = "";
  if (S.atTab === "atr" && falt) {
    const e = S.fEst.get(i.c);
    cuerpo = `<div class="at-info-3">
      <section class="at-box"><h3>Producto</h3><table class="at-kv">
        ${fila("Nombre", esc(i.n))}${fila("Código", esc(i.c))}${fila("Laboratorio", esc(i.l) || "–")}${fila("Línea", esc(i.li) || "–")}${fila("Genérico", esc(i.ge) || "–")}${fila("Familia", esc(i.fa) || "–")}
        ${fila("Tipo en la empresa", `<span class="at-cat ${esc(i.cat)}">${esc(i.cat)}</span> ${NOM_TIPO[i.cat] || ""}`)}${fila("Patrón de venta", esc(PATRON_T[i.pat] || "–"))}
        ${fila("ADI (cada cuántos meses vende)", i.adi ?? "–")}${fila("CV² (variación de la cantidad)", i.cv2 ?? "–")}${fila("Meses con venta (últimos 12)", conV)}</table></section>
      <section class="at-box"><h3>Situación</h3><table class="at-kv">
        ${fila("Stock en droguería", "<b>0</b>")}${fila("Stock en las sucursales", fCaja(i.sts || 0, i.fr))}${fila(`Le falta a`, `${i.s.length} sucursales · ${nf(i.t)} cajas`)}
        ${fila("Sucursales", i.s.map(x => `${esc(corto(x.f))} ${nf(x.q)}`).join(" · "))}
        ${fila("Respuesta", e ? `${esc(textoEstado(e))}${vencida(e) ? " <b class='neg'>(venció)</b>" : ""}<br><small class="muted">${esc(e.porNombre || "")} · ${fmtF(e.fecha)}${e.comentario ? " · " + esc(e.comentario) : ""}</small>` : "Sin responder")}</table></section>
      <section class="at-box"><h3>Abastecimiento</h3><table class="at-kv">
        ${fila("Tipo", "Compra")}${fila("Proveedor", esc(i.l) || "–")}${fila("Costo por caja", i.k ? "S/ " + i.k.toLocaleString("es-PE", { maximumFractionDigits: 2 }) : "–")}
        ${fila("Valor de lo que falta", i.k ? "S/ " + nf(Math.round(i.t * i.k)) : "–")}${fila("Unidad", i.fr > 1 ? `caja de ${i.fr} fracciones` : "caja")}</table></section></div>`;
  } else if (S.atTab === "red") {
    if (!S.red) { cargarRed(); cuerpo = '<p class="at-nota">Cargando la información de la red…</p>'; }
    else {
      const x = S.red.get(i.c), mia = falt ? "" : (A.nombre || "");
      const crit = falt ? `Para ${A.C} días + ${A.Sg} de seguridad (criterio general de Abastecimiento).`
        : `Tu sucursal: ${A.C} días + ${A.Sg} de seguridad · venta diaria según ${A.fte === "motor" ? "pronóstico estadístico" : `ventas de los últimos ${A.fte} días`} · ${A.tipos === "todos" ? "todo lo que se vende" : "tipo A y B lo necesario"}${i.aj ? `<br><b>Este producto tiene criterio propio:</b> ${esc(i.aj)}` : ""}`;
      const cob = r => r.d <= 0 ? '<span class="at-cob" style="background:#9e9e9e">sin venta</span>' : `<span class="at-cob" style="background:${r.s / r.d < (falt ? A.Sg : A.Sg) ? "#d9302c" : r.s / r.d < A.C + A.Sg ? "#e0a030" : r.s / r.d <= (A.C + A.Sg) * 2 ? "#43a047" : "#1e6bb8"}">${r.s / r.d > 999 ? "> 999" : nf(Math.floor(r.s / r.d))} días</span>`;
      cuerpo = `<section class="at-box"><h3>Criterio que se aplica</h3><p class="at-nota" style="color:inherit">${crit}</p></section>` + (!x ? `<p class="at-nota">${esc(S.redErr || "Este producto no tiene información de la red.")}</p>` :
        `<section class="at-box"><h3>El producto en toda la red</h3><div class="at-scroll" style="border:0;border-radius:0"><table class="at-mes"><thead><tr><th>Sucursal</th><th>Tipo</th><th>Venta diaria</th><th>Stock</th><th>Cobertura</th><th>Necesita</th><th>Enviar</th><th>De droguería</th><th>Sobra</th></tr></thead><tbody>
          <tr class="b"><th>Droguería FS</th><td></td><td></td><td class="n">${fCaja(x.dg, i.fr)}</td><td></td><td></td><td></td><td></td><td></td></tr>
          ${[...x.r].sort((a, b) => (a.f === mia ? -1 : b.f === mia ? 1 : (a.d > 0 ? a.s / a.d : 1e9) - (b.d > 0 ? b.s / b.d : 1e9))).map(r => `<tr${r.f === mia ? ' class="mia"' : ""}><th>${esc(r.f)}</th><td><span class="at-cat ${esc(r.t)}">${esc(r.t)}</span></td>
            <td class="n">${fCaja(r.d, i.fr)}</td><td class="n">${fCaja(r.s, i.fr)}</td><td class="n">${cob(r)}</td><td class="n">${fCaja(r.n, i.fr)}</td><td class="n"><b>${r.e ? nf(r.e) : "·"}</b></td><td class="n">${r.e ? nf(r.g) : ""}</td><td class="n">${r.x ? nf(r.x) : ""}</td></tr>`).join("")}
          </tbody></table></div></section>`);
    }
  } else if (S.atTab === "atr") {
    cuerpo = `<div class="at-info-3">
      <section class="at-box"><h3>Producto</h3><table class="at-kv">
        ${fila("Nombre", esc(i.n))}${fila("Código", esc(i.c))}${fila("Laboratorio", esc(i.l) || "–")}${fila("Línea", esc(i.li) || "–")}${fila("Genérico", esc(i.ge) || "–")}${fila("Familia", esc(i.fa) || "–")}
        ${fila("Tipo en tu local", `<span class="at-cat ${esc(i.cat)}">${esc(i.cat)}</span> ${NOM_TIPO[i.cat] || ""}`)}${fila("Patrón de venta", esc(PATRON_T[i.pat] || "–"))}
        ${fila("ADI (cada cuántos meses vende)", i.adi ?? "–")}${fila("CV² (variación de la cantidad)", i.cv2 ?? "–")}${fila("Meses con venta (últimos 12)", conV)}</table></section>
      <section class="at-box"><h3>Estado del inventario</h3>
        <div class="at-barra"><div class="ab-col"><div class="ab-v" style="top:${yy(nec)}%;bottom:${100 - yy(seg)}%"><span>${fCaja(nec, i.fr)}</span></div><div class="ab-r" style="top:${yy(seg)}%"><span>${fCaja(seg, i.fr)}</span></div></div>
          <div class="ab-f der" style="top:${yy(i.st)}%">← ${fCaja(i.st, i.fr)} <small>stock hoy</small></div>
          <div class="ab-f izq" style="top:${yy(enC)}%"><small>en ${A.C} días</small> ${fCaja(enC, i.fr)} →</div></div>
        <p class="at-nota">Estado: <b style="color:${colE}">${Math.round(estado * 100)} %</b> · rojo = stock de seguridad (${A.Sg} días) · verde = lo que necesita (${A.C} + ${A.Sg} días)</p></section>
      <section class="at-box"><h3>Abastecimiento</h3><table class="at-kv">
        ${fila("Tipo", "Envío desde droguería")}${fila("Tu stock", fCaja(i.st, i.fr))}${fila("Venta diaria", `${fCaja(i.d, i.fr)} <small class="muted">(${esc(i.vd || "")})</small>`)}
        ${fila("Cobertura", i.d <= 0 ? "sin venta" : i.cob == null ? "–" : nf(i.cob) + " días")}${fila(`Necesita (${A.C} + ${A.Sg} días)`, fCaja(nec, i.fr))}
        ${fila("Se te enviará", `<b>${i.pide ? nf(i.pide) : "–"}</b>`)}
        ${i.pide ? fila("Sale de", [i.drog ? `${nf(i.drog)} de droguería` : "", ...(i.de || []).map(x => `${nf(x.q)} de ${esc(x.f)}`), i.cmp ? `${nf(i.cmp)} por comprar` : ""].filter(Boolean).join(" · ") || "–") : ""}
        ${fila("Unidad", i.fr > 1 ? `caja de ${i.fr} fracciones` : "caja")}${i.aj ? fila("Criterio propio", esc(i.aj)) : ""}</table></section></div>`;
  } else if (S.atTab === "pron") {
    const lab = [...meses, ...fm], real = [...hv, ...fm.map((m, k) => k === 0 && i.av != null ? i.av : null)];
    const hace = k => fm.map(m => { const [y, mo] = m.split("-"); const j = meses.indexOf(`${+y - k}-${mo}`); return j >= 0 ? hv[j] : null; });
    const celdas = a => a.map(v => `<td class="n">${v == null ? '<span class="muted">·</span>' : fCaja(v, i.fr)}</td>`).join("");
    cuerpo = `<section class="at-box"><h3>Venta en ${donde} y pronóstico</h3>${svgGraf(lab, [
        { nombre: "Venta real", tipo: "linea", color: "#7cb342", data: real },
        { nombre: "Pronóstico", tipo: "linea", color: "#e53935", data: [...meses.map(() => null), ...(i.pr || [])] }], i.fr)}</section>
      <div class="at-scroll"><table class="at-mes"><thead><tr><th></th>${fm.map(m => `<th>${etM(m)}</th>`).join("")}</tr></thead><tbody>
        <tr><th>Venta hace 2 años</th>${celdas(hace(2))}</tr><tr><th>Venta hace 1 año</th>${celdas(hace(1))}</tr>
        <tr><th>Venta real${A.avDia ? ` <small class="muted">(al ${A.avDia})</small>` : ""}</th>${celdas(fm.map((m, k) => k === 0 && i.av != null ? i.av : null))}</tr>
        <tr class="b"><th>Pronóstico</th>${celdas(i.pr || [])}</tr></tbody></table></div>
      <p class="at-nota">Método estadístico usado: <b>${esc(i.met || "–")}</b>. El pronóstico es de ${donde}, con su venta de cada mes.</p>`;
  } else {
    const f = planLocal(i, A), rw = (t, k, b) => `<tr${b ? ' class="b"' : ""}><th>${t}</th>${f.map(x => `<td class="n">${fCaja(x[k], i.fr)}</td>`).join("")}</tr>`;
    cuerpo = `<section class="at-box"><h3>Plan de tu local (12 meses)</h3>${svgGraf(f.map(x => x.m), [
        { nombre: "Envío propuesto", tipo: "barra", color: "#1e88e5", data: f.map(x => x.env) },
        { nombre: "Demanda", tipo: "barra", color: "#fbc02d", data: f.map(x => x.dem) },
        { nombre: "Stock inicial", tipo: "linea", color: "#7cb342", data: f.map(x => x.ini) },
        { nombre: `Necesita (${A.C} + ${A.Sg} d)`, tipo: "linea", color: "#fb8c00", data: f.map(x => x.obj), puntos: false },
        { nombre: "Stock de seguridad", tipo: "linea", color: "#e53935", data: f.map(x => x.seg), puntos: false }], i.fr)}</section>
      <div class="at-scroll"><table class="at-mes"><thead><tr><th></th>${f.map(x => `<th>${etM(x.m)}</th>`).join("")}</tr></thead><tbody>
        ${rw(`Necesita (${A.C} + ${A.Sg} días)`, "obj")}${rw("Stock de seguridad", "seg")}${rw("Stock inicial", "ini")}${rw("Demanda", "dem", 1)}${rw("Envío propuesto", "env", 1)}${rw("Stock final", "fin")}</tbody></table></div>
      <p class="at-nota">Con el pronóstico de cada mes: cuando tu stock baja de la seguridad (${A.Sg} días) se propone un envío para cubrir ${A.C} días + ${A.Sg} de seguridad. Es una estimación; lo que se envía de verdad lo decide Abastecimiento.</p>`;
  }
  $("atInfoC").innerHTML = `<div class="at-info-cab"><div><h2>${esc(i.n)}</h2><div class="muted">Código ${esc(i.c)} · ${esc(i.l)} · ${falt ? "toda la empresa" : esc(nombreFarm(A.suc))}</div></div>
      <button type="button" class="btn sm" data-cerrar-info aria-label="Cerrar">✕</button></div>
    <div class="at-tabs" role="tablist">${tabs.map(([k, t]) => `<button type="button" role="tab" data-at-tab="${k}" aria-selected="${S.atTab === k}">${t}</button>`).join("")}</div>${cuerpo}`;
}
$("atInfo").addEventListener("click", e => { const t = e.target.closest("[data-at-tab]"); if (t) { S.atTab = t.dataset.atTab; pintarInfo(); } });
["atTabla", "atDlg"].forEach(t => $(t).addEventListener("click", e => {
  const b = e.target.closest("[data-info]"); if (b) return abrirInfo(b.dataset.info);
  const r = e.target.closest("[data-resp]"); if (r) { S.atEdit = r.dataset.resp; S.atForm = null; S.atBus = ""; cargarGenericos().then(() => S.atEdit && pintarAten()); pintarAten(); return; }
  const box = e.target.closest("[data-rf]"); if (!box) return;
  const ac = e.target.closest("[data-ralt-c]");
  if (ac) { const p = S.catIdx.get(ac.dataset.raltC); leerAtForm(box); const sel = [...altsForm(S.atResp?.get(S.atEdit))];
    if (p && sel.length < MAX_ALT && !sel.some(a => a.c === p.c)) sel.push({ c: p.c, n: p.n }); S.atForm.alts = sel; S.atBus = ""; return pintarAten(); }
  const qa = e.target.closest("[data-ralt-quitar]");
  if (qa) { leerAtForm(box); const sel = [...altsForm(S.atResp?.get(S.atEdit))]; sel.splice(+qa.dataset.raltQuitar, 1); S.atForm.alts = sel; return pintarAten(); }
  if (e.target.closest("[data-rcancelar]")) { S.atEdit = null; S.atForm = null; pintarAten(); }
  else if (e.target.closest("[data-rguardar]")) guardarResp(box.dataset.rf);
  else if (e.target.closest("[data-rquitar]")) deleteDoc(doc(db, "atencion_resp", `${miFarm()}__${box.dataset.rf}`))
    .then(() => { S.atEdit = null; S.atForm = null; toast("Respuesta quitada"); pintarAten(); }).catch(x => { $("atRMsg").hidden = false; $("atRMsg").textContent = textoError(x); });
}));
["atTabla", "atDlg"].forEach(t => $(t).addEventListener("change", e => {
  if (e.target.name !== "atR") return;
  const box = e.target.closest("[data-rf]");
  leerAtForm(box); if (S.atForm.estado === "otro_medicamento") cargarGenericos().then(() => S.atEdit && pintarAten());
  pintarAten();
}));
["atTabla", "atDlg"].forEach(t => $(t).addEventListener("input", e => {
  if (!e.target.matches("[data-rbus]")) return;
  S.atBus = e.target.value;
  const i = (S.aten?.items || []).find(x => x.c === S.atEdit) || { c: S.atEdit }, box = $("atRes");
  box.innerHTML = resBusqueda(i, S.atBus, () => false, "data-ralt-c"); box.hidden = !S.atBus.trim();
}));
$("atXls").addEventListener("click", () => {
  const A = S.aten, suc = esAdmin() ? (S.atSuc || FARMACIAS[0]) : miFarm();
  if (!A?.items?.length) return toast("Aún no hay lista publicada para descargar.");
  const datos = (esAdmin() ? A.items : A.items.filter(visAten)).map(i => { const r = S.atResp?.get(i.c);
    return { "Código": i.c, Producto: i.n, Laboratorio: i.l || "", Tipo: i.cat || "", "Cobertura (días)": i.d <= 0 ? "sin venta" : i.cob ?? "",
      "Venta diaria": +Number(i.d || 0).toFixed(2), "Tu stock": i.st, "Se te enviará": i.pide || 0,
      Urgente: i.urg ? "Sí" : "", Nota: [i.pide && i.falta ? `${i.falta} sin stock en droguería` : "", ...(i.de || []).map(x => `${x.q} de ${x.f}`), i.cmp ? `${i.cmp} por comprar` : "", i.aj ? "Criterio propio: " + i.aj : "", i.cmb ? "En cambio de " + i.cmb : "", i.rmp ? quienDrog(estVig(i.c)) + " lo reemplaza por " + i.rmp : "", i.enl ? "En lugar de " + i.enl + " (" + quienEnl(i.enl) + ")" : "",
        ...(i.alt || []).map(a => `${a.c} ${a.n}: tienes ${a.st}${a.cob != null ? ` (${a.cob} días)` : ""}`)].filter(Boolean).join(" · "),
      "Respuesta de droguería": estVig(i.c) ? textoEstado(estVig(i.c)) + (estVig(i.c).comentario ? " · " + estVig(i.c).comentario : "") : "",
      Respuesta: r ? RESP_AT.find(x => x.id === r.estado)?.txt || r.estado : "", "Medicamento en su cambio": r?.alternativa || "", Comentario: r?.comentario || "",
      "Respondió": r?.porNombre || "", Fecha: r ? aFecha(r.fecha) || "" : "" }; });
  excelDe(datos, "Atención", "atencion_" + corto(suc).replace(/\W+/g, "_").toLowerCase());
});
$("fsTabla").addEventListener("click", e => { const b = e.target.closest("[data-finfo]"); if (b) abrirInfo(b.dataset.finfo, "falt"); });
$("atInfo").addEventListener("click", e => { if (e.target.closest("[data-cerrar-info]") || e.target === $("atInfo")) $("atInfo").close(); });
$("atQ").addEventListener("input", e => { S.atQ = e.target.value; pintarAten(); });
$("atSuc").addEventListener("change", e => { S.atSuc = e.target.value; escucharAten(); pintarAten(); });

/* ===================== exportar a Excel ===================== */
let XLSX = null;
async function descargarExcel(filas, nombre, conFarmacia) {
  await cargarGenericos();   // para la columna Línea
  try { XLSX ??= await import("https://cdn.jsdelivr.net/npm/xlsx@0.18.5/+esm"); }
  catch { return toast("No se pudo preparar el Excel. Revisa tu internet e inténtalo de nuevo."); }
  const estado = d => d.solicitud?.estado === "pendiente" ? "Reactivación pedida" : d.solicitud?.estado === "rechazada" ? "Reactivación rechazada" : "Bloqueado";
  const datos = filas.sort((a, b) => (a.farmacia + a.producto).localeCompare(b.farmacia + b.producto)).map(d => ({
    ...(conFarmacia ? { Farmacia: corto(d.farmacia), "Almacén (kardex)": d.farmacia } : {}),
    "Código": String(d.codpro).startsWith(SIN_COD) ? "" : d.codpro,
    Producto: d.producto,
    "Línea": lineaDe(d),
    Laboratorio: d.laboratorio || "",
    Motivo: d.motivo,
    Comentario: d.comentario || "",
    Desde: aFecha(d.desde) || "",
    "Bloqueado por": d.porNombre || "",
    Estado: estado(d),
    "En la lista": d.fueraCatalogo ? "No" : "Sí",
    ...(conFarmacia ? { Revisar: d.revisar || "" } : {})
  }));
  excelDe(datos, "Bloqueados", nombre);
}
async function excelDe(datos, hojaNom, nombre, conFecha = true) {
  try { XLSX ??= await import("https://cdn.jsdelivr.net/npm/xlsx@0.18.5/+esm"); }
  catch { return toast("No se pudo preparar el Excel. Revisa tu internet e inténtalo de nuevo."); }
  const hoja = XLSX.utils.json_to_sheet(datos, { cellDates: true, dateNF: "dd/mm/yyyy" });
  const cols = Object.keys(datos[0] || { Producto: "" });
  hoja["!cols"] = cols.map(c => ({ wch: Math.min(48, Math.max(c.length, ...datos.map(d => String(d[c] instanceof Date ? "00/00/0000" : d[c]).length)) + 2) }));
  const libro = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(libro, hoja, hojaNom);
  XLSX.writeFile(libro, conFecha ? `${nombre}_${hoyISO()}.xlsx` : `${nombre}.xlsx`);
}
// Excel con varias hojas: [[nombre de la hoja, filas], …]
async function excelHojas(hojas, nombre) {
  try { XLSX ??= await import("https://cdn.jsdelivr.net/npm/xlsx@0.18.5/+esm"); }
  catch { return toast("No se pudo preparar el Excel. Revisa tu internet e inténtalo de nuevo."); }
  const libro = XLSX.utils.book_new();
  for (const [hojaNom, datos] of hojas) { if (!datos.length) continue; const hoja = XLSX.utils.json_to_sheet(datos), cols = Object.keys(datos[0]);
    hoja["!cols"] = cols.map(c => ({ wch: Math.min(48, Math.max(c.length, ...datos.map(d => String(d[c] ?? "").length)) + 2) })); XLSX.utils.book_append_sheet(libro, hoja, hojaNom.slice(0, 31)); }
  XLSX.writeFile(libro, `${nombre}_${hoyISO()}.xlsx`);
}
// AUXILIAR de cada producto (quién lo atiende en el almacén): del conteo por laboratorio y persona; en los laboratorios
// que contaron dos personas, por producto (el que contó cada uno). planos/auxiliares.json = { lab: {laboratorio: n}, prod: {código: n} }
S.auxMap = null;
// + los laboratorios puestos a mano (Lotes y vencimientos → «Auxiliar por laboratorio»): proy_config/auxlab = { lab: {LABORATORIO: n} } (mandan sobre el archivo)
const auxIndexar = () => { const m = S.auxMap; S.auxLabN = new Map(Object.entries({ ...(m.lab || {}), ...(S.auxMan || {}) }).filter(([, v]) => +v > 0).map(([k, v]) => [norm(k).replace(/[^A-Z0-9]/g, ""), +v])); };
const cargarAux = () => S.auxCarga ??= Promise.all([fetch("planos/auxiliares.json?v=202612230200").then(r => r.json()), getDoc(doc(db, "proy_config", "auxlab")).then(d => d.data()?.lab || {}).catch(() => ({}))])
  .then(([m, man]) => { S.auxMap = m; S.auxMan = man; auxIndexar(); if (S.vista === "vRep") pintarRep(); }).catch(() => { S.auxMap = { lab: {}, prod: {} }; S.auxMan = {}; auxIndexar(); });
const auxDe = (c, lab) => { const m = S.auxMap; if (!m) return null; const k = String(c || "").trim(), p = m.prod[k] ?? m.prod[k.padStart(5, "0")];
  if (p != null) return p; const l = norm(lab || "").replace(/[^A-Z0-9]/g, ""); if (!l) return null;
  if (S.auxLabN.has(l)) return S.auxLabN.get(l); for (const [k2, v] of S.auxLabN) if (k2.length > 5 && (l.startsWith(k2) || k2.startsWith(l))) return v; return null; };
const auxTxt = n => n ? `Auxiliar ${n}` : "Sin auxiliar";
// FICHA DEL PRODUCTO en una ventana (la misma de Proyección: real vs. pronóstico y reparto por farmacia de todas las sucursales)
function abrirFichaProd(c, f = "") {
  const dl = $("fichaDlg"), fr = $("fichaFrame"); $("fichaDlgTit").textContent = c + " · " + (prodCat(c)?.n || "") + (f ? " · " + corto(f) : "");
  // si la ficha ya está cargada (o cargándose) no se recarga: se espera a que esté lista y se cambia de producto
  if (!fr.src) fr.src = "proyeccion.html?solo=ficha&c=" + encodeURIComponent(c) + "&f=" + encodeURIComponent(f) + "&v=" + VERSION_PROY;
  else { let n = 0; const ir = () => { let w = null; try { w = fr.contentWindow; } catch {} if (w?.verFichaP) w.verFichaP(c, f); else if (++n < 120) setTimeout(ir, 500); }; ir(); }
  if (!dl.open) dl.showModal();
}
document.addEventListener("click", e => { const a = e.target.closest("[data-fichap]"); if (!a) return; e.preventDefault(); abrirFichaProd(a.dataset.fichap, a.dataset.fichaf || ""); });
// VENTAS (3 meses + semanas del mes en curso) de la misma ficha: la ventana de la ficha se carga escondida al abrir el módulo
function rpPrepararVentas() {
  const fr = $("fichaFrame"); if (!fr.src) fr.src = "proyeccion.html?solo=ficha&v=" + VERSION_PROY;
  if (S.rpVtasEsp) return; S.rpVtasEsp = true; let firma = "";
  // se vigila la ficha: cuando tiene los datos (o le llegan las ventas por día) se vuelve a pintar la columna
  setInterval(() => { if (S.vista !== "vRep" && S.vista !== "vSeg") return; let f2 = "";
    try { f2 = fr.contentWindow?.fichaDatosFirma?.() || ""; } catch {}
    S.rpVtasOk = !!f2; if (f2 !== firma) { firma = f2; if (S.vista === "vRep") pintarRpCmp(); else pintarSeg(); } }, 2500);
}
const MES_C = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
function rpVentasTxt(c, f) {
  if (!S.rpVtasOk || !f) return '<span class="muted">…</span>';
  let r; try { r = $("fichaFrame").contentWindow.ventasRes(c, f); } catch { return ""; }
  if (!r) return '<span class="muted">…</span>';
  if (r.sin) return '<span class="muted" title="Sin ventas guardadas de este producto">–</span>';
  const n = v => v == null ? "–" : nf(Math.round(v * 10) / 10);
  return `<span class="rp-vm">${r.meses.map(([m, v]) => `${MES_C[+m.slice(5) - 1]} <b>${n(v)}</b>`).join(" · ")}</span>` +
    (r.conDias ? `<span class="rp-vs">${MES_C[+r.act.slice(5) - 1]}: ${r.sem.map((v, i) => `S${i + 1} <b>${n(v)}</b>`).join(" · ") || "–"}</span>` : "");
}
$("fichaDlg").addEventListener("click", e => { if (e.target.closest("[data-cerrar-dlg]") || e.target === $("fichaDlg")) $("fichaDlg").close(); });
// PROVEEDOR de la última compra: del kardex guardado (las compras de «Kardex por producto»); se leen una vez con la ficha escondida
S.provUlt = null;
function cargarProvs() {
  if (S.provCarga) return; S.provCarga = true;
  const fr = $("fichaFrame"); if (!fr.src) fr.src = "proyeccion.html?solo=ficha&v=" + VERSION_PROY;
  let n = 0; const t = setInterval(async () => { let w = null; try { w = fr.contentWindow; } catch {}
    if (!w?.kardexCompras) { if (++n > 120) clearInterval(t); return; } clearInterval(t);
    try { const r = await w.kardexCompras("", ""), m = new Map();
      for (const c of r.compras) { const x = m.get(c.cod); if (!x || c.fecha > x.f) m.set(c.cod, { f: c.fecha, cli: c.cli }); }
      S.provUlt = m; if (S.vista === "vPed") pintarPedidos(); else if (S.vista === "vSeg") pintarSeg(); } catch (e) { console.warn("proveedores", e); } }, 1000);
}
// el guardado en el maestro (desde el próximo kardex) o, si no, el de la última compra guardada de ese producto
const provUlt = (c, u) => u?.[3] || S.provUlt?.get(c)?.cli || (cargarProvs(), "");
/* ===================== LOCAL NUEVO =====================
   Venta diaria promedio de las sucursales elegidas (de la ficha: los últimos meses completos de su historial del kardex) × los días
   × el %; lo que se puede enviar = hasta el stock de droguería (último kardex). Opcional: solo los productos de un listado (Excel con códigos). */
S.ln = { lista: null };
function pintarLoc() {
  if (S.vista !== "vLoc") return; rpPrepararVentas(); cargarCatalogo(); if (!S.auxMap) cargarAux();
  if (!$("lnSucs").innerHTML) { const def = ["ALMACEN HEROES", "ALMACEN MERCADO", "ALMACEN ANDALUZ", "ALMACEN HUANCAS", "ALMACEN MCDO.TAMBO"];
    $("lnSucs").innerHTML = '<span class="muted">Sucursales de referencia:</span> ' + FARMACIAS.filter(f => /^ALMACEN /.test(f)).map(f => `<label class="check"><input type="checkbox" value="${esc(f)}" ${def.includes(f) ? "checked" : ""}> ${esc(corto(f))}</label>`).join(" "); }
}
$("lnF").addEventListener("change", async e => { const a = e.target.files[0]; e.target.value = ""; if (!a) return;
  try { XLSX ??= await import("https://cdn.jsdelivr.net/npm/xlsx@0.18.5/+esm");
    const wb = XLSX.read(await a.arrayBuffer()), f = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: "", raw: false }), cods = [];
    let lab = ""; S.ln.info = new Map();
    for (const r of f) { const a0 = String(r[0] ?? "").trim(); if (/^Laboratorio\s*:/i.test(a0)) { lab = a0.replace(/^Laboratorio\s*:\s*/i, "").trim(); continue; }
      const c = a0.replace(/\.0$/, ""); if (/^\d+$/.test(c)) { const k = c.padStart(5, "0"); cods.push(k); S.ln.info.set(k, { n: String(r[1] ?? "").trim(), lab }); } }
    if (!cods.length) throw new Error("no tiene códigos en la primera columna");
    S.ln.lista = [...new Set(cods)]; $("lnFTxt").textContent = `«${a.name}»: ${nf(S.ln.lista.length)} productos`;
  } catch (x) { toast(`«${a.name}»: ${x.message || x}`); } });
$("lnOk").addEventListener("click", async () => {
  const farms = [...$("lnSucs").querySelectorAll("input:checked")].map(i => i.value); if (!farms.length) return toast("Marque al menos una sucursal de referencia.");
  const dias = Math.max(1, +$("lnDias").value || 30), pct = Math.max(1, +$("lnPct").value || 100) / 100, nM = +$("lnMeses").value || 3;
  const fr = $("fichaFrame"); if (!fr.src) fr.src = "proyeccion.html?solo=ficha&v=" + VERSION_PROY;
  $("lnEst").textContent = "Leyendo las ventas…"; let r = null;
  for (let i = 0; i < 240 && !r; i++) { try { r = fr.contentWindow?.ventasPorFarm?.(farms, nM); } catch {} if (!r) await new Promise(ok => setTimeout(ok, 500)); }
  if (!r) return $("lnEst").textContent = "No se pudieron leer las ventas. Intente de nuevo en unos segundos.";
  if (!S.karStock) { $("lnEst").textContent = "Leyendo el stock de droguería…"; for (let i = 0; i < 60 && !S.karStock; i++) await new Promise(ok => setTimeout(ok, 500)); }
  await cargarAux();
  const redP = x => { const e = Math.floor(x); return x - e <= 0.45 ? e : Math.ceil(x); }, porC = new Map(r.filas.map(p => [p.c, p]));
  const cods = S.ln.lista || r.filas.map(p => p.c), out = [];
  for (const c of cods) { const p = porC.get(c), pc = prodCat(c), vd = p ? farms.reduce((a, f) => a + (p.porFarm[f] || 0), 0) / farms.length * pct : 0;
    let req = vd > 0 ? redP(vd * dias) : 0; if (vd > 0 && !req) req = 1;   // se vende en la red: al menos 1 para tenerlo en el local
    const st = +(S.karStock?.[c]?.["DROGUERIA FS"]?.[0] || 0), env = Math.min(req, Math.floor(st + 1e-9)), cos = +(S.karProd?.[c]?.[2] || 0);
    if (!S.ln.lista && !req) continue;
    const inf = S.ln.info?.get(c);
    out.push({ "Código": c, "Descripción": inf?.n || p?.n || pc?.n || "", Laboratorio: inf?.lab || pc?.ln || "", ...Object.fromEntries(farms.map(f => [`Venta diaria ${corto(f)}`, p ? Math.round((p.porFarm[f] || 0) * 1000) / 1000 : 0])),
      "Venta diaria promedio": Math.round(vd * 1000) / 1000, [`Requerido ${dias} días`]: req, "Stock droguería": Math.round(st * 100) / 100, "Se puede enviar": env, "Falta (comprar)": Math.max(0, req - env),
      "Costo unit.": Math.round(cos * 100) / 100, "Costo de lo que se envía": Math.round(env * cos * 100) / 100, Auxiliar: auxTxt(auxDe(c, pc?.ln || "")) }); }
  const rq = out.filter(x => x[`Requerido ${dias} días`] > 0), sum = k => rq.reduce((a, x) => a + (+x[k] || 0), 0);
  const resumen = [["Sucursales de referencia", farms.map(corto).join(", ")], ["Meses de venta", r.meses.join(", ")], ["Días", dias], ["% de la venta", Math.round(pct * 100) + " %"],
    ["Productos que se requieren", rq.length], ["Unidades requeridas", sum(`Requerido ${dias} días`)], ["Productos que se pueden enviar", rq.filter(x => x["Se puede enviar"] > 0).length],
    ["Unidades que se pueden enviar", sum("Se puede enviar")], ["Productos sin stock en droguería", rq.filter(x => !x["Se puede enviar"]).length], ["Unidades que faltan (comprar)", sum("Falta (comprar)")],
    ["Costo de lo que se puede enviar (S/)", Math.round(sum("Costo de lo que se envía") * 100) / 100]].map(([a, b]) => ({ Concepto: a, Valor: b }));
  $("lnRes").innerHTML = resumen.slice(4).map(x => `<div class="card ent-card"><b>${typeof x.Valor === "number" ? nf(x.Valor) : esc(x.Valor)}</b><small>${esc(x.Concepto)}</small></div>`).join("");
  $("lnEst").textContent = `Ventas de ${r.meses.join(", ")} · ${nf(rq.length)} productos se requieren`;
  excelHojas([["Local nuevo", out], ["Resumen", resumen]], `local_nuevo_${dias}_dias`);
});
/* ===================== PLANIFICADOR INTELIGENTE (prueba) =====================
   Cómo trabajan los sistemas de reposición (RELEX, Slimstock…), con los datos del kardex. NO guarda ni cambia nada: solo calcula y muestra.
   1) Clasificación ABC (cuánto deja el producto en toda la red, a costo) y XYZ (qué tan pareja es su venta en cada sucursal).
   2) Pronóstico: prueba 6 métodos con los 3 últimos meses (como si no los conociera) y se queda con el que más acertó.
   3) Venta perdida por quiebre: días seguidos sin vender cuando lo normal era vender → se suma lo que habría vendido.
   4) Aprende: de su error (si siempre se queda corto o se pasa, se corrige), de las urgencias, de los quiebres y de lo que ustedes cambian a mano.
   5) Colchón según la variación (error del pronóstico) y el nivel de servicio de su clase.
   6) Envío = objetivo − stock; si droguería no alcanza, se reparte primero a la sucursal que se quedaría sin stock antes. */
S.pl = null;
const PL_NS = [.90, .93, .95, .97, .98, .99, .995], PL_Z = [1.282, 1.476, 1.645, 1.881, 2.054, 2.326, 2.576];
const PL_BASE = { AX: 4, AY: 3, AZ: 2, BX: 3, BY: 2, BZ: 1, CX: 2, CY: 1, CZ: 0 };   // nivel de servicio de cada clase (índice en PL_NS)
// unidades enteras que cubren la venta con esa probabilidad (venta de poca rotación: 0, 1, 2… por semana)
const plPois = (m, p) => { let k = 0, t = Math.exp(-m), c = t; while (c < p && k < 1000) { k++; t *= m / k; c += t; } return k; };
const plDM = m => new Date(+m.slice(0, 4), +m.slice(5, 7), 0).getDate();
const plMed = a => a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0;
const plDes = a => { if (a.length < 2) return 0; const m = plMed(a); return Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / (a.length - 1)); };
// MÉTODOS: con la venta DIARIA de cada mes (x, del más antiguo al último) dan la venta diaria esperada del mes siguiente
const PL_MET = {
  p3: { n: "Promedio de 3 meses", f: x => x.length >= 3 ? plMed(x.slice(-3)) : null },
  p6: { n: "Promedio de 6 meses", f: x => x.length >= 6 ? plMed(x.slice(-6)) : null },
  ses: { n: "Suavizado (más peso a lo reciente)", f: x => { if (x.length < 4) return null; let l = plMed(x.slice(0, 3)); for (const v of x.slice(3)) l = .35 * v + .65 * l; return l; } },
  holt: { n: "Con tendencia (sube o baja)", f: x => { if (x.length < 6) return null; let l = plMed(x.slice(0, 3)), b = (plMed(x.slice(3, 6)) - l) / 3;
    for (const v of x.slice(3)) { const lp = l; l = .3 * v + .7 * (l + b); b = .15 * (l - lp) + .85 * b; } return Math.max(0, l + b); } },
  est: { n: "Con temporada (mismo mes del año pasado)", f: x => { if (x.length < 24 || plMed(x.slice(-24)) * 30 < 3) return null;
    const g = plMed(x.slice(-24)), i1 = x.length - 12, i2 = x.length - 24; if (!(x[i1] > g && x[i2] > g) && !(x[i1] < g && x[i2] < g)) return null;   // el mismo mes, alto (o bajo) los dos años
    const a = plMed(x.slice(-15, -12)); if (!(a > 0)) return null;
    return x[x.length - 12] * Math.min(2, Math.max(.5, plMed(x.slice(-3)) / a)); } },
  cro: { n: "Venta salteada (cada cuánto y cuánto)", f: x => { if (x.length < 6 || x.filter(v => v > 0).length < 2 || x.filter(v => !(v > 0)).length / x.length < .3) return null;
    let z = null, p = null, k = 1; for (const v of x) { if (v > 0) { if (z == null) { z = v; p = k; } else { z = .15 * v + .85 * z; p = .15 * k + .85 * p; } k = 1; } else k++; } return z / p * .925; } },
};
function plCalcular(o, LT, R) {
  const H = LT + R, hasta = o.dias?.hasta || "", act = hasta.slice(0, 7), hmAll = o.hfm, hm = hmAll.filter(m => m !== act).slice(-36), off = hmAll.length;
  const farms = o.farmacias.filter(f => /^ALMACEN /.test(f)), n = o.dias?.n || 0, prim = o.dias?.primero ?? 0;
  const fechaDia = i => { const d = new Date(hasta + "T12:00:00"); d.setDate(d.getDate() - (n - 1 - i)); return fLoc(d).slice(0, 10); };
  const mesDia = Array.from({ length: n }, (_, i) => fechaDia(i).slice(0, 7));
  const desde90 = fLoc(new Date(Date.now() - 90 * 864e5)).slice(0, 10);
  // URGENCIAS de los últimos 90 días por sucursal y producto
  const urg = new Map(); for (const d of S.ped?.datos || []) { if (!d.suc || !d.cod || !d.f || fLoc(d.f).slice(0, 10) < desde90) continue; const k = d.suc + "|" + d.cod; urg.set(k, (urg.get(k) || 0) + 1); }
  // CORRECCIONES A MANO (Reposición por reportes): lo que decidieron contra lo que daba el reporte (vendió − stock)
  const cor = new Map();
  for (const r of [...(S.rp?.sucs || []), ...(S.rp?.arch || [])]) { if (!r.suc) continue; const pre = rpElKey(r, "");
    const qr = new Map(r.items.map(it => { const fr = +it.fr || +(S.karProd?.[it.c]?.[1]) || 0; return [it.c, redPed(it.ce + (fr ? it.cf / fr : 0) - it.se - (fr ? it.sf / fr : 0))]; }));
    for (const [k, el] of S.rpEleg || []) { if (!k.startsWith(pre) || !rpElMan(el) || el.q == null) continue; const c = k.slice(pre.length), base = qr.get(c) ?? 0, q = +el.q || 0;
      if (q === base || q === 0) continue; const x = cor.get(r.suc + "|" + c) || cor.set(r.suc + "|" + c, { up: 0, down: 0 }).get(r.suc + "|" + c); if (q > base) x.up++; else x.down++; } }
  // ABC: lo que deja cada producto en la red (12 meses, a costo; si no hay costo, por unidades)
  const val = new Map();
  for (const p of o.p) { let u = 0; for (const f of farms) { const h = p.hf?.[f]; if (!h) continue; const o2 = off - h.length; for (const m of hm.slice(-12)) { const v = h[hmAll.indexOf(m) - o2]; if (v > 0) u += v; } }
    if (u > 0) val.set(p.c, u * (+(S.karProd?.[p.c]?.[2]) || +p.k || 1)); }
  const abc = new Map(), tot = [...val.values()].reduce((a, v) => a + v, 0); let ac = 0;
  for (const [c, v] of [...val].sort((a, b) => b[1] - a[1])) { ac += v; abc.set(c, ac - v < tot * .8 ? "A" : ac - v < tot * .95 ? "B" : "C"); }
  const filas = [];
  for (const p of o.p) for (const f of farms) {
    const h = p.hf?.[f] || [], o2 = off - h.length, dv = p.dv?.[f] || [];
    const vendD = dv.some(([i, q]) => i >= prim && q > 0), stk = S.karStock ? +(S.karStock[p.c]?.[f]?.[0] || 0) : +(p.st?.[f] || 0);
    let ult12 = 0; for (const m of hm.slice(-12)) ult12 += +h[hmAll.indexOf(m) - o2] || 0;
    if (!(ult12 > 0) && !vendD) continue;
    // ---- QUIEBRES (de las ventas por día): días seguidos sin vender cuando lo normal era vender
    const dia = new Array(n).fill(0); for (const [i, q] of dv) if (i >= 0 && i < n) dia[i] += q;
    // meses donde las ventas por día no cuadran con el mes (faltan días en el kardex): esos días no cuentan como «sin vender»
    const malo = new Set(); { const sm = new Map(); for (let i = prim; i < n; i++) sm.set(mesDia[i], (sm.get(mesDia[i]) || 0) + dia[i]);
      for (const [m, v] of sm) { const hv = +h[hmAll.indexOf(m) - o2] || 0; if (m !== act && hv > 0 && v < hv * .5) malo.add(m); } }
    const envL = (S.sg?.env?.get(f + "|" + p.c) || []).map(e => String(e.fecha).slice(0, 10));
    const llegoEnvio = y => { const a = fechaDia(Math.max(prim, y - 2)), b = fechaDia(Math.min(n - 1, y + 3)); return envL.some(e => e >= a && e <= b); };
    const val0 = n - prim, tot0 = dia.slice(prim).reduce((a, v) => a + v, 0); let lam = val0 > 0 ? tot0 / val0 : 0, corr = [], perd = new Map(), qNow = 0;
    if (lam >= .15) for (let pasada = 0; pasada < 2; pasada++) {
      // racha tan larga que, vendiendo lo normal, pasaría menos de 1 vez en 20 en 90 días (mínimo 4 días)
      const L = Math.max(4, Math.ceil(7.5 / lam)); corr = []; let i0 = null;
      for (let i = prim; i <= n; i++) { const cero = i < n && !(dia[i] > 0) && !malo.has(mesDia[i]);
        if (cero && i0 == null) i0 = i; if (!cero && i0 != null) { const L2 = i - i0, fin = i === n;
          // es QUIEBRE solo si hay prueba: la racha llega a hoy y hoy está en 0, o al terminar la racha le llegó un envío (se repuso)
          if (fin ? stk < 1 && (L2 >= L || lam * L2 >= .5) : L2 >= L && llegoEnvio(i - 1)) corr.push([i0, i - 1]); i0 = null; } }
      const enCorr = corr.reduce((a, [x, y]) => a + y - x + 1, 0); if (val0 - enCorr > 0) lam = tot0 / (val0 - enCorr); }
    for (const [x, y] of corr) for (let i = x; i <= y; i++) perd.set(mesDia[i], (perd.get(mesDia[i]) || 0) + lam);
    const dQ = corr.reduce((a, [x, y]) => a + y - x + 1, 0), perdT = [...perd.values()].reduce((a, v) => a + v, 0);
    if (corr.length && corr[corr.length - 1][1] === n - 1 && stk < 1) qNow = n - corr[corr.length - 1][0];
    // ---- serie: venta diaria de cada mes, con lo perdido por quiebre ya sumado
    let x = hm.map(m => { const v = h[hmAll.indexOf(m) - o2]; return v == null ? null : ((+v || 0) + (perd.get(m) || 0)) / plDM(m); });
    const i1 = x.findIndex(v => v != null && v > 0); x = i1 < 0 ? [] : x.slice(i1).map(v => v || 0);
    // ---- PRONÓSTICO: cada método pronostica los 3 últimos meses sin conocerlos; gana el que menos se equivoca
    let mej = null;
    if (x.length >= 4) for (const [k, M] of Object.entries(PL_MET)) { let err = 0, act2 = 0, sesgo = 0, signos = new Set(), ok = true;
      for (let j = 3; j >= 1; j--) { const t = x.length - j, pr = M.f(x.slice(0, t)); if (pr == null) { ok = false; break; } const dm = plDM(hm[hm.length - x.length + t] || "2026-01");
        const e = (x[t] - pr) * dm; err += Math.abs(e); act2 += x[t] * dm; sesgo += e; signos.add(Math.sign(e)); }
      const pts = err + Math.abs(sesgo);   // se castiga al que SIEMPRE se queda corto (o se pasa): en venta a saltos, el error solo premia al que pronostica bajo
      if (ok && (!mej || pts < mej.pts - 1e-9)) mej = { k, err, pts, act: act2, sesgo, unSigno: signos.size === 1 && !signos.has(0), f: M.f(x) }; }
    let fc = mej ? mej.f : x.length ? plMed(x.slice(-3)) : (vendD ? lam : 0), met = mej ? mej.k : "p3";
    if (!x.length && vendD) met = "nuevo";
    const prec = mej && mej.act > 0 ? Math.max(0, 1 - mej.err / mej.act) : null;
    // APRENDE DE SU ERROR: si los 3 meses se equivocó para el mismo lado (más de 15%), corrige
    let bias = 0; if (mej && mej.unSigno && mej.act > 0) { const b = mej.sesgo / mej.act; if (Math.abs(b) > .15) bias = Math.max(-.4, Math.min(.4, b)); }
    fc = Math.max(0, fc * (1 + bias));
    // EL MES EN CURSO: lo vendido en los días que van del mes (como «al 11»). Si va más rápido que el pronóstico, lo sube (pesa según los días que van)
    let sens = null; if (act && n) { let cur = 0, dd = 0; for (let i = prim; i < n; i++) if (mesDia[i] === act) { dd++; cur += dia[i]; }
      if (dd > 0 && cur > 0) { const mez = (fc * 45 + cur) / (45 + dd); if (mez > fc * 1.05) { sens = { cur, dd, antes: fc }; fc = mez; } } }
    // ---- CLASE
    const r12 = x.slice(-12), cv = plMed(r12) > 0 ? plDes(r12) / plMed(r12) : 9, xyz = r12.length < 3 ? "Z" : cv < .5 ? "X" : cv < 1 ? "Y" : "Z", cl = (abc.get(p.c) || "C") + xyz;
    // ---- APRENDE de urgencias, quiebres y correcciones a mano: sube o baja el nivel de servicio
    const k = f + "|" + p.c, nu = urg.get(k) || 0, co = cor.get(k), ap = [];
    let paso = 0; if (nu) { paso += nu >= 3 ? 2 : 1; ap.push(`🚨 ${nu} urgencia${nu > 1 ? "s" : ""} en 90 días`); }
    if (dQ) { paso++; ap.push(`📉 se quedó sin stock ${dQ} día${dQ > 1 ? "s" : ""}`); }
    if (co && co.up >= 2 && co.up > co.down) { paso++; ap.push(`✋ le subieron la cantidad a mano ${co.up} veces`); }
    if (co && co.down >= 2 && co.down > co.up) { paso--; ap.push(`✋ le bajaron la cantidad a mano ${co.down} veces`); }
    const i0n = PL_BASE[cl], iN = Math.max(0, Math.min(PL_NS.length - 1, i0n + paso));
    // ---- COLCHÓN: según el error del pronóstico (o la variación) en los días hasta el próximo envío; mínimo, lo que da el azar (Poisson)
    const sM = mej ? 1.25 * mej.err / 3 : plDes(r12) * 30;
    const simple = redPed((x.length ? plMed(x.slice(-3)) : lam) * H - stk);
    const mx = x.length ? Math.max(0, ...x.slice(-7).map(v => v * 30)) : 0;   // su mejor mes de los últimos 6 (y el actual), en unidades
    const row = { mx, c: p.c, n: p.n, f, cl, met, prec, bias, sens, fc, sM, iN, nsB: PL_NS[i0n], ns: PL_NS[iN], stk, simple, env: 0, lim: false, dQ, perdT, qNow, nu, co, ap, regla: [],
      lost: perdT, k: +(S.karProd?.[p.c]?.[2]) || +p.k || 0 };
    plObjNec(row, H); filas.push(row);
  }
  // ---- REEMPLAZOS: lo que vendía el producto viejo se suma al nuevo (en la misma sucursal) y el viejo no se pide
  const N = S.rpN || {}, porFC = new Map(filas.map(x => [x.f + "|" + x.c, x]));
  for (const x of filas) { const rv = N.reemp?.get(x.c); if (!rv?.nuevo || plDrogDe(x.c) > 0) continue;   // si droguería tiene del viejo, se sigue atendiendo normal
    const y = porFC.get(x.f + "|" + String(rv.nuevo));
    if (y && x.fc * 30 >= .05) { y.fc += x.fc; y.mx = 0; y.regla.push(`🔁 se suma la venta de ${x.c} – ${x.n} (reemplazado): +${nf(Math.round(x.fc * 300) / 10)} al mes`); plObjNec(y, H); } }
  // ---- LO QUE DICEN LA SUCURSAL Y DROGUERÍA: bloqueos, reemplazos, respuestas y notas (la más reciente manda)
  for (const x of filas) plReglas(x, N);
  // ---- REPARTO del stock de droguería: si no alcanza, primero a la que se quedaría sin stock antes
  const porC = new Map(); for (const x of filas) if (x.nec > 0) (porC.get(x.c) || porC.set(x.c, []).get(x.c)).push(x);
  for (const [c, l] of porC) { const d = Math.max(0, Math.floor(+(S.karStock?.[c]?.["DROGUERIA FS"]?.[0] || 0) + 1e-9)); for (const x of l) x.drog = d;
    if (l.reduce((a, x) => a + x.nec, 0) <= d) { for (const x of l) x.env = x.nec; continue; }
    for (const x of l) x.lim = true; let q = d;
    while (q > 0) { let b = null, bc = Infinity; for (const x of l) { if (x.env >= x.nec) continue; const cv = (x.stk + x.env) / Math.max(x.fc, 1e-6); if (cv < bc) { bc = cv; b = x; } } if (!b) break; b.env++; q--; } }
  return { filas, farms, hm, hasta, H, D: R, LT };
}
// objetivo y lo que se pide: venta de H días + colchón (con tope: entre 7 días y medio período de venta), o unidades enteras en los de poca venta
function plObjNec(x, H) { const z = PL_Z[x.iN], mH = x.fc * H, sH = Math.max(x.sM * Math.sqrt(H / 30), Math.sqrt(x.fc * H));
  const col = Math.min(z * sH, x.fc * Math.max(7, H / 2)), qP = mH > 0 && mH < 60 ? plPois(mH, PL_NS[x.iN]) : 0;
  x.obj = Math.max(mH + col, qP); x.tope = null;
  // TOPE DE SENTIDO COMÚN en los de poca venta: no dejar en la sucursal más que su MEJOR MES reciente (+25%), escalado a los días que se atienden
  if (mH < 30 && x.mx > 0 && x.met !== "est" && !x.qNow) { const tp = Math.max(x.mx * H / 30 * 1.25, mH + 1, 1); if (x.obj > tp + 1e-9) { x.tope = { antes: x.obj, a: tp }; x.obj = tp; } }
  x.col = x.obj - mH; x.nec = redPed(x.obj - x.stk); if (x.stk < 1 && x.fc * 90 >= .5) x.nec = Math.max(x.nec, 1); x.cob = x.fc > 0 ? x.stk / x.fc : null; }
const PL_NUM = { UNO: 1, UNA: 1, DOS: 2, TRES: 3, CUATRO: 4, CINCO: 5, SEIS: 6, SIETE: 7, OCHO: 8, NUEVE: 9, DIEZ: 10 };
const PL_NEG = /\bNO (ATENDER|ATIENDAN|DESPACHAR|ENVIAR|ENVIE|MANDAR|REQUIER|SE REQUIERE|SE NECESITA)|POR AHORA NO|PRIMERO QUE TERMINE|SE ROTA POR/, PL_POS = /\b(ATENDER|ATIENDAN|ATENDERLE|ENVIAR|MANDAR|DESPACHAR|DALE|URGENTE|URGENCIA)\b|\bSI (SE )?REQUIERE|SEGUIR ENTREGANDO|SI ENVIAR|POR LO MENOS|REQUI\w* TENER|NECESITO|DEBE TENER|DEBERIA ENVIAR|CONTAR CON/;
const plDrogDe = c => +(S.karStock?.[c]?.["DROGUERIA FS"]?.[0] || 0);
// ¿alguien pidió atenderlo en los últimos 60 días? (nota «atender / dale / urgente…»): un reemplazo no lo frena
const plNotaSi = (x, N) => { const d = Date.now() - 60 * 864e5, fe = v => { const t = v?.toDate ? v.toDate() : v ? new Date(v) : null; return t && !isNaN(t) ? +t : 0; };
  const r = N.resp?.get(x.f + "__" + x.c), l = [...(r ? [{ t: (r.estado === "si_requiere" ? "SI REQUIERE " : "") + (r.comentario || ""), f: fe(r.fecha) }] : []), ...(N.nota?.get(x.f + "__" + x.c)?.notas || []).map(z => ({ t: z.txt || "", f: fe(z.fh) }))];
  return l.some(z => z.f >= d && !PL_NEG.test(norm(z.t)) && PL_POS.test(norm(z.t))); };
function plReglas(x, N) {
  const cero = t => { x.nec = 0; x.regla.push(t); };
  for (const id of [x.f + "__" + x.c, "TODAS__" + x.c, "DROGUERIA FS__" + x.c]) { const b = S.bloqueos?.get(id); if (b?.estado === "bloqueado") return cero("⛔ bloqueado" + (b.motivo ? ": " + b.motivo : "") + " → no se pide"); }
  const bt = N.bat?.get(x.c); if (bt) return cero("🚫 atención bloqueada" + (bt.motivo ? ": " + bt.motivo : "") + " → no se pide");
  const rv = N.reemp?.get(x.c), dv = rv?.nuevo ? plDrogDe(x.c) : 0;
  if (rv?.nuevo && dv > 0) x.regla.push(`🔁 tiene reemplazo (${rv.nuevo}), pero droguería tiene ${nf(dv)} de este: se atiende normal`);
  else if (rv?.nuevo && !plNotaSi(x, N)) return cero(`🔁 reemplazado por ${rv.nuevo}${rv.nNuevo ? " – " + rv.nNuevo : ""} → no se pide (su venta pasa al nuevo)`);
  // lo que se dijo de este producto en los últimos 60 días: respuesta de la sucursal, sus notas y el comunicado de droguería. La más reciente manda
  const fe = v => { const d = v?.toDate ? v.toDate() : v ? new Date(v) : null; return d && !isNaN(d) ? +d : 0; }, desde = Date.now() - 60 * 864e5, l = [];
  const r = N.resp?.get(x.f + "__" + x.c); if (r) l.push({ t: [RESP_TXT_RP[r.estado] || "", r.comentario || ""].filter(Boolean).join(": "), e: r.estado, f: fe(r.fecha) });
  for (const z of N.nota?.get(x.f + "__" + x.c)?.notas || []) l.push({ t: z.txt || "", f: fe(z.fh) });
  const g = N.gest?.get(x.c); if (g?.nota) l.push({ t: g.nota, f: fe(g.fecha), gest: true });
  for (const z of N.rec?.get(x.f + "|" + x.c) || []) if (z.nota) l.push({ t: z.nota, f: fe(z.dia ? z.dia + "T12:00:00" : z.fecha) });
  const NEG = PL_NEG, POS = PL_POS;
  let ult = null; for (const z of l.filter(z => z.f >= desde).sort((a, b) => a.f - b.f)) { const T = norm(z.t);
    const pol = z.e === "otro_medicamento" || z.e === "no_requiere" || NEG.test(T) ? -1 : z.e === "si_requiere" || POS.test(T) ? 1 : z.e === "no_se_mueve" ? -.5 : 0; if (pol) ult = { ...z, pol, T }; }
  if (!ult) return;
  const cita = `«${String(ult.t).slice(0, 90)}»${ult.gest ? " (droguería)" : ""}`;
  if (ult.pol === -1) return cero(`🗒️ dijeron que no: ${cita} → no se pide`);
  if (ult.pol === -.5) { if (x.stk >= 1) cero(`🗒️ ${cita} → no se pide (tiene stock)`); return; }
  const m = ult.T.match(/(?:POR LO MENOS|TENER|MAS DE|CONTAR CON|ENVIAR|ATENDER|MANDAR|DESPACHAR)\s+(\d+|UNO|UNA|DOS|TRES|CUATRO|CINCO|SEIS|SIETE|OCHO|NUEVE|DIEZ)\b/), q = m ? +m[1] || PL_NUM[m[1]] : 0;
  if (q > 0 && q <= Math.max(10, x.fc * 90)) { const n2 = Math.max(x.nec, Math.ceil(q - x.stk)); x.regla.push(`🗒️ ${cita} → que tenga al menos ${q}${n2 > x.nec ? `: pide ${n2}` : " (ya lo cubre)"}`); x.nec = n2; }
  else x.regla.push(`🗒️ ${cita} → se atiende lo calculado`);
}
const plPorque = x => { const t = [];
  if (x.met === "nuevo") t.push("🆕 producto nuevo en la sucursal: con la venta por día");
  else t.push(`📈 ${PL_MET[x.met]?.n || "Promedio"}${x.prec != null && x.met !== "cro" && x.prec >= .4 ? ` (acertó ${Math.round(x.prec * 100)}% en los 3 últimos meses)` : ""}`);
  if (x.sens) t.push(`📅 este mes ya vendió ${nf(Math.round(x.sens.cur * 10) / 10)} en ${x.sens.dd} días: el pronóstico sube de ${nf(Math.round(x.sens.antes * 300) / 10)} a ${nf(Math.round(x.fc * 300) / 10)} al mes`);
  if (x.bias) t.push(`🧠 venía pronosticando de ${x.bias > 0 ? "menos" : "más"} (${Math.round(Math.abs(x.bias) * 100)}%): se corrige`);
  if (x.dQ) t.push(`📉 sin stock ${x.dQ} día${x.dQ > 1 ? "s" : ""}: habría vendido ~${nf(Math.round(x.perdT))} más (ya sumado)`);
  t.push(...x.ap.filter(a => !a.startsWith("📉")));
  if (x.ns !== x.nsB) t.push(`🎯 nivel de servicio ${Math.round(x.nsB * 1000) / 10}% → ${Math.round(x.ns * 1000) / 10}%`);
  if (x.tope) t.push(`✂️ tope: su mejor mes reciente fue ${nf(Math.round(x.mx * 10) / 10)}; no se deja más de ${nf(Math.round(x.tope.a * 10) / 10)} en la sucursal (sin tope daba ${nf(Math.round(x.tope.antes * 10) / 10)})`);
  t.push(...(x.regla || []));
  if (x.lim) t.push(`⚖️ droguería no alcanza para todas (${nf(x.drog)}): reparto por riesgo`);
  return t; };
function plVis() { if (!S.pl) return []; const suc = $("plSuc").value, v = $("plVer").value, c1 = $("plCla").value, q = norm($("plQ").value).trim();
  return S.pl.filas.filter(x => (!suc || x.f === suc) && (!c1 || x.cl.includes(c1)) && (!q || norm(`${x.c} ${x.n}`).includes(q)) &&
    (v === "nec" ? x.nec > 0 : v === "at" ? x.env > 0 : v === "now" ? x.qNow > 0 : v === "q90" ? x.dQ > 0 : v === "apr" ? x.ns !== x.nsB || x.bias : v === "falta" ? x.nec > x.env : v === "reg" ? x.regla?.length : true)); }
function pintarPlan() {
  if (S.vista !== "vPlan") return; rpPrepararVentas(); cargarCatalogo(); cargarPedidos(); escucharRp(); escucharRpNotas(); escucharAsig();
  if (!S.sg.env && !S.sg.cargando) sgCargarEnvios().then(() => { if (S.vista === "vPlan") pintarPlan(); }).catch(() => {});
  $("plDiasB").querySelectorAll("button").forEach(b => b.classList.toggle("act", b.dataset.pld === $("plR").value));
  if (!$("plSuc").options.length) $("plSuc").innerHTML = '<option value="">Todas</option>' + FARMACIAS.filter(f => /^ALMACEN /.test(f)).map(f => `<option value="${esc(f)}">${esc(corto(f))}</option>`).join("");
  const R = S.pl; if (!R) { $("plRes").innerHTML = ""; $("plTabla").innerHTML = '<tbody><tr class="vacia"><td>Presione «Calcular» (lee el historial de ventas del kardex; tarda unos segundos).</td></tr></tbody>'; return; }
  const suc = $("plSuc").value, base = R.filas.filter(x => !suc || x.f === suc);
  // DISPONIBILIDAD: de lo que se vende (pronóstico > 0), cuánto tiene al menos 1 en stock; y ponderado por la venta
  const act = base.filter(x => x.fc * 30 >= .5), disp = act.filter(x => x.stk >= 1), vT = act.reduce((a, x) => a + x.fc, 0), vD = disp.reduce((a, x) => a + x.fc, 0);
  const conP = base.filter(x => x.prec != null), eT = conP.reduce((a, x) => a + (1 - x.prec) * x.fc, 0), wT = conP.reduce((a, x) => a + x.fc, 0);
  const pct = v => (Math.round(v * 1000) / 10).toLocaleString("es-PE") + " %";
  const perdS = base.reduce((a, x) => a + x.perdT * x.k, 0), env = base.reduce((a, x) => a + x.env, 0), falta = base.reduce((a, x) => a + Math.max(0, x.nec - x.env), 0);
  $("plRes").innerHTML = [[act.length ? pct(disp.length / act.length) : "–", `Disponibilidad hoy (${nf(disp.length)} de ${nf(act.length)} productos que se venden tienen stock)`, disp.length / act.length >= .95 ? "verde" : "rojo"],
    [vT ? pct(vD / vT) : "–", "Disponibilidad ponderada por venta (como la mide RELEX)", vD / vT >= .97 ? "verde" : "amb"],
    [wT ? pct(1 - eT / wT) : "–", "Precisión del pronóstico (3 últimos meses)", ""],
    [nf(base.filter(x => x.qNow > 0).length), "Quebrados ahora (vendía y hoy tiene 0)", "rojo"],
    [nf(base.filter(x => x.dQ > 0).length), `Con quiebre en 90 días · venta perdida ~S/ ${nf(Math.round(perdS))}`, "amb"],
    [nf(base.filter(x => x.ns !== x.nsB || x.bias).length), "Aprendieron (urgencias, quiebres, correcciones, su error)", "azul"],
    [nf(base.reduce((a, x) => a + x.nec, 0)), `Lo que piden para ${R.D} días${R.LT ? ` (+${R.LT} que tarda en llegar)` : ""} · ${nf(base.filter(x => x.nec > 0).length)} productos`, ""],
    [nf(env), `✅ Lo que REALMENTE se atiende (con lo que hay en droguería) · ${nf(base.filter(x => x.env > 0).length)} productos · S/ ${nf(Math.round(base.reduce((a, x) => a + x.env * x.k, 0)))}`, "verde"],
    [nf(falta), `No alcanza en droguería (comprar) · ${nf(base.filter(x => x.nec > x.env).length)} productos`, falta ? "rojo" : ""]]
    .map(([b, t, k]) => `<div class="card ent-card"><b>${b}</b><small>${k ? `<span class="chip ${k}">${esc(t)}</span>` : esc(t)}</small></div>`).join("");
  // disponibilidad por sucursal
  if (!suc) { const P = new Map(); for (const x of R.filas) { if (!(x.fc * 30 >= .5)) continue; const s = P.get(x.f) || P.set(x.f, [0, 0]).get(x.f); s[0]++; if (x.stk >= 1) s[1]++; }
    $("plSucs").innerHTML = '<b>Disponibilidad por sucursal:</b> ' + [...P].sort((a, b) => a[1][1] / a[1][0] - b[1][1] / b[1][0]).map(([f, [a, d]]) => `<span class="chip ${d / a >= .95 ? "verde" : d / a >= .9 ? "amb" : "rojo"}">${esc(corto(f))} ${pct(d / a)}</span>`).join(" "); }
  else $("plSucs").innerHTML = "";
  if ($("plModo").value === "rep") return plPintarReparto(R);
  const l = plVis().sort((a, b) => (b.qNow > 0) - (a.qNow > 0) || (b.nec > 0) - (a.nec > 0) || (a.cob ?? 1e9) - (b.cob ?? 1e9) || b.fc - a.fc);
  const n1 = v => nf(Math.round(v * 10) / 10), uno = !!suc;
  $("plEst").textContent = `Ventas de ${R.hm[0] || ""} a ${R.hm[R.hm.length - 1] || ""} · kardex hasta ${R.hasta} · ${nf(l.length)} filas${l.length > 1500 ? " (se ven 1 500; el Excel trae todas)" : ""}`;
  $("plTabla").innerHTML = `<thead><tr>${uno ? "" : "<th>Sucursal</th>"}<th>Producto</th><th>Clase</th><th class="der">Venta/mes (pronóstico)</th><th class="der">Nivel de servicio</th><th class="der">Colchón</th><th class="der">Objetivo</th><th class="der">Stock</th><th class="der">Pide (${R.D} días)</th><th class="der">Se atiende</th><th class="der">Solo promedio</th><th>Notas y comentarios</th><th>Por qué</th></tr></thead><tbody>` +
    (l.length ? l.slice(0, 1500).map(x => `<tr class="${x.qNow ? "pl-q" : x.ns !== x.nsB || x.bias ? "pl-a" : ""}">${uno ? "" : `<td><b>${esc(corto(x.f))}</b></td>`}<td class="p"><a href="#" data-fichap="${esc(x.c)}" data-fichaf="${esc(x.f)}"><b>${esc(x.n)}</b></a><br><small class="muted">${esc(x.c)}</small></td>
      <td><span class="chip ${x.cl[0] === "A" ? "verde" : x.cl[0] === "B" ? "azul" : ""}">${x.cl}</span></td><td class="der">${n1(x.fc * 30)}</td><td class="der">${Math.round(x.ns * 1000) / 10}%</td><td class="der">${n1(x.col)}</td><td class="der">${n1(x.obj)}</td>
      <td class="der ${x.stk < 1 ? "rojo-t" : ""}"><b>${n1(x.stk)}</b>${x.qNow ? `<small class="rojo-t"><br>sin stock hace ${x.qNow} d</small>` : ""}</td><td class="der"><b>${nf(x.nec)}</b></td>
      <td class="der ${x.env < x.nec ? "rojo-t" : ""}"><b>${nf(x.env)}</b>${x.nec > 0 ? `<small class="muted"><br>drog. ${nf(x.drog ?? 0)}</small>` : ""}</td><td class="der muted">${nf(x.simple)}</td>
      <td class="rp-notas">${rpNotas(x.f, x.c).map(n => `<div class="rp-nota ${n.k}">${esc(n.t)}${n.q ? ` <small>${esc(n.q)}</small>` : ""}</div>`).join("")}</td>
      <td class="pl-pq">${plPorque(x).map(t => `<div>${esc(t)}</div>`).join("")}</td></tr>`).join("")
      : `<tr class="vacia"><td colspan="13">Nada con estos filtros.</td></tr>`) + "</tbody>";
}
// REPARTO DE DROGUERÍA POR PRODUCTO: cuánto hay, cuánto piden todas, cuánto se atiende a cada una y cuánto queda o falta
function plReparto() { const l = plVis(), cods = new Set(l.map(x => x.c)), G = new Map();
  for (const x of S.pl.filas) { if (!cods.has(x.c) || !(x.nec > 0)) continue; (G.get(x.c) || G.set(x.c, []).get(x.c)).push(x); }
  return [...G].map(([c, rs]) => { const pide = rs.reduce((a, x) => a + x.nec, 0), at = rs.reduce((a, x) => a + x.env, 0), d = rs[0].drog ?? 0;
    return { c, n: rs[0].n, d, pide, at, queda: Math.max(0, Math.floor(d) - at), falta: Math.max(0, pide - at), rs: rs.sort((a, b) => b.env - a.env || b.nec - a.nec), sinNada: rs.filter(x => !(x.env > 0)).length }; })
    .sort((a, b) => (b.falta > 0) - (a.falta > 0) || b.sinNada - a.sinNada || b.pide - a.pide); }
function plPintarReparto(R) {
  const l = plReparto(), alc = l.filter(g => !g.falta).length;
  $("plEst").textContent = `${nf(l.length)} productos que piden · ${nf(alc)} alcanzan para todas · ${nf(l.length - alc)} no alcanzan (${nf(l.filter(g => g.sinNada).length)} con alguna sucursal que se queda sin nada)`;
  $("plTabla").innerHTML = `<thead><tr><th>Producto</th><th class="der">Stock droguería</th><th class="der">Piden todas (${R.D} días)</th><th class="der">Se atiende</th><th class="der">Queda en droguería</th><th class="der">Falta (comprar)</th><th>Reparto a cada sucursal: se atiende / pidió (stock que tiene)</th></tr></thead><tbody>` +
    (l.length ? l.slice(0, 1500).map(g => `<tr class="${g.falta ? (g.sinNada ? "pl-q" : "pl-f") : ""}"><td class="p"><a href="#" data-fichap="${esc(g.c)}"><b>${esc(g.n)}</b></a><br><small class="muted">${esc(g.c)}</small></td>
      <td class="der"><b>${nf(g.d)}</b></td><td class="der">${nf(g.pide)}</td><td class="der"><b>${nf(g.at)}</b></td><td class="der">${nf(g.queda)}</td><td class="der ${g.falta ? "rojo-t" : ""}"><b>${g.falta ? nf(g.falta) : "✓ alcanza"}</b></td>
      <td class="pl-rep">${g.rs.map(x => `<span class="pl-r ${x.env >= x.nec ? "ok" : x.env > 0 ? "par" : "no"}" title="${esc(plPorque(x).join(" · "))}"><b>${esc(corto(x.f))}</b> ${nf(x.env)}/${nf(x.nec)} <small>(${nf(Math.round(x.stk * 10) / 10)})</small></span>`).join("")}</td></tr>`).join("")
      : `<tr class="vacia"><td colspan="7">Nada con estos filtros.</td></tr>`) + "</tbody>";
}
$("plModo").addEventListener("change", pintarPlan);
$("plOk").addEventListener("click", async () => {
  const fr = $("fichaFrame"); if (!fr.src) fr.src = "proyeccion.html?solo=ficha&v=" + VERSION_PROY;
  const est = t => $("plEst").textContent = t; est("Leyendo el historial de ventas…"); let o = null;
  for (let i = 0; i < 240 && !o; i++) { try { o = fr.contentWindow?.planDatos?.(); } catch {} if (!o) await new Promise(ok => setTimeout(ok, 500)); }
  if (!o) return est("No se pudo leer el historial. Intente de nuevo en unos segundos.");
  if (!S.karStock) est("Leyendo el stock del kardex…"); for (let i = 0; i < 60 && !S.karStock; i++) await new Promise(ok => setTimeout(ok, 500));
  est("Leyendo urgencias y correcciones…"); try { await Promise.race([S.pedListo, new Promise(ok => setTimeout(ok, 8000))]); } catch {}
  est("Calculando…"); await new Promise(ok => setTimeout(ok, 30));
  const LT = Math.max(0, +$("plLT").value || 0), R = Math.max(1, Math.round(+$("plR").value || 7));
  try { S.pl = plCalcular(o, LT, R); } catch (e) { console.error(e); return est("Error al calcular: " + (e.message || e)); }
  pintarPlan();
});
["plSuc", "plVer", "plCla"].forEach(id => $(id).addEventListener("change", pintarPlan)); $("plQ").addEventListener("input", pintarPlan);
["plLT", "plR"].forEach(id => $(id).addEventListener("change", () => { if (S.pl) $("plOk").click(); else pintarPlan(); }));
$("plDiasB").addEventListener("click", e => { const b = e.target.closest("[data-pld]"); if (!b) return; $("plR").value = b.dataset.pld; $("plR").dispatchEvent(new Event("change")); });
$("plXls").addEventListener("click", () => { const l = plVis(); if (!l.length) return toast("Primero presione «Calcular».");
  const r1 = v => Math.round(v * 10) / 10;
  const fila = x => ({ Sucursal: corto(x.f), "Código": x.c, Producto: x.n, Clase: x.cl, "Método elegido": x.met === "nuevo" ? "Producto nuevo" : PL_MET[x.met]?.n || "", "Acierto del pronóstico": x.prec == null ? "" : Math.round(x.prec * 100) + "%",
    "Venta/mes (pronóstico)": r1(x.fc * 30), "Nivel de servicio": Math.round(x.ns * 1000) / 10 + "%", "Colchón": r1(x.col), Objetivo: r1(x.obj), Stock: r1(x.stk), "Días sin stock (90 d)": x.dQ, "Venta perdida estimada": r1(x.perdT),
    [`Pide (${S.pl.D} días)`]: x.nec, "Se atiende": x.env, "No alcanza (comprar)": Math.max(0, x.nec - x.env), "Stock droguería": x.drog ?? "", "Solo promedio (sin colchón)": x.simple,
    "Notas y comentarios": rpNotas(x.f, x.c).map(n => n.t + (n.q ? ` (${n.q})` : "")).join(" · "), "Por qué": plPorque(x).join(" · ") });
  const como = [["1. Clasificación", "ABC: A = el 80% de lo que deja la red (a costo), B = el siguiente 15%, C = el resto. XYZ: X = venta pareja, Y = sube y baja, Z = salteada."],
    ["2. Pronóstico", "Prueba 6 métodos pronosticando los 3 últimos meses como si no los conociera, y usa el que menos se equivocó en cada producto y sucursal (castigando al que siempre se queda corto). Si en el mes en curso ya va vendiendo más rápido, el pronóstico sube."],
    ["3. Venta perdida", "Si pasó días seguidos sin vender cuando lo normal era vender (o hoy tiene 0), suma lo que habría vendido. Así no aprende a mandar menos al que se quiebra."],
    ["4. Aprende de su error", "Si los 3 meses se quedó corto (o se pasó) más de 15%, corrige el pronóstico para ese lado."],
    ["5. Aprende de ustedes", "Urgencias en 90 días, quiebres y cantidades que suben a mano en Reposición por reportes: suben su nivel de servicio. Si se las bajan, baja."],
    ["6. Colchón", "Nivel de servicio de su clase (AX 98%, AY 97%, AZ 95%, BX 97%, BY 95%, BZ 93%, CX 95%, CY 93%, CZ 90%) × el error del pronóstico en los días hasta el próximo envío."],
    ["7. Envío", `Objetivo = venta de ${S.pl.H} días (${S.pl.D} días que se atienden${S.pl.LT ? ` + ${S.pl.LT} que tarda en llegar` : ""}) + colchón. Pide = objetivo − stock. Se atiende = lo que alcanza en droguería. Si droguería no alcanza, primero a la que se quedaría sin stock antes.`]].map(([a, b]) => ({ Paso: a, "Cómo funciona": b }));
  const sucs = [...new Set(S.pl.filas.filter(x => x.nec > 0).map(x => x.f))].sort();
  const rep = plReparto().map(g => ({ "Código": g.c, Producto: g.n, "Stock droguería": g.d, [`Piden todas (${S.pl.D} días)`]: g.pide, "Se atiende": g.at, "Queda en droguería": g.queda, "Falta (comprar)": g.falta,
    ...Object.fromEntries(sucs.map(f => { const x = g.rs.find(y => y.f === f); return [corto(f), x ? `${x.env} de ${x.nec}` : ""]; })) }));
  excelHojas([["Plan", l.map(fila)], ["Reparto de droguería", rep], ["Cómo funciona", como]], "planificador_inteligente"); });
/* ===================== DANIEL ABASTECIMIENTO =====================
   Reposición por reportes + Planificador inteligente, en automático y por sucursal. No hay que subir nada:
   · Reporte = lo vendido en los últimos N días (kardex) − su stock (como el TXT que se subía)
   · Módulo = lo que pide el módulo de la sucursal (lo mismo que su Excel de comparación)
   · Planificador = pronóstico + colchón + lo que dicen las notas (bloqueos, «no enviar», mínimos…)
   El sistema recomienda (y dice de dónde sale); usted decide: ✔ conforme, otro número o ✕.
   Decisiones: proy_config/dab_<SUCURSAL> = { tipo: "dab", suc, datos: JSON [[código, { q, de, rec, por, fecha }]], actualizado } */
/* ===================== LABORATORIOS: CÓMO SE ATIENDE CADA UNO (base estandarizada, editable) =====================
   proy_config/lab_politica = { datos: JSON { COD: { c, n, modo, tags: [], siempre: [sucursales], com, por, fecha } } }
   modo (uno solo): historico | demanda | rm | todos | solicitud | no — es lo que usa Daniel Abastecimiento para recomendar.
   etiquetas (varias): RM, OTC, PRES (receta), VIS (visita médica), COM (comisionable), DERMA, GEN (genéricos), APOYO. */
const LAB_MODOS = { historico: ["📊", "Por histórico (planificador)"], demanda: ["🛒", "Por demanda"], rm: ["👔", "Con RM (representante)"], todos: ["🏪", "Se envía a todas"], solicitud: ["✋", "A solicitud"], no: ["⛔", "No atender"] };
const LAB_TAGS = { RM: "RM", OTC: "OTC", PRES: "Con receta", VIS: "Visita médica", COM: "Comisionable", DERMA: "Derma", GEN: "Genéricos", APOYO: "Lab. de apoyo" };
S.labPol = null;
/* POLÍTICAS DE CANJE (Excel «POLITICAS DE CANJE»: sigla del laboratorio → «3 MESES» / «SIN CANJES»; hoja PROGRAMACION: día de recojo de cada mes)
   se guardan en proy_config/canje = { pol: {SIGLA: texto}, rec: {1..12: día}, archivo, subido, por } */
S.canje = null;
function escucharCanje() { if (S.canjeSub) return; S.canjeSub = true;
  S.subs.push(onSnapshot(doc(db, "proy_config", "canje"), d => { S.canje = d.exists() ? d.data() : { pol: {}, rec: {} }; if (S.vista === "vDab") pintarDab(); if (S.vista === "vLot") pintarLot(); }, () => { S.canjeSub = false; }));
  S.subs.push(() => { S.canjeSub = false; }); }
const canjeProxRecojo = () => { const R = S.canje?.rec || {}, h = new Date(); for (let i = 0; i < 13; i++) { const d = new Date(h.getFullYear(), h.getMonth() + i, 1), dia = +R[d.getMonth() + 1]; if (!dia) continue; const f = new Date(d.getFullYear(), d.getMonth(), dia); if (f >= new Date(h.getFullYear(), h.getMonth(), h.getDate())) return f; } return null; };
function canjeChip(c) { const sg = String(prodCat(c)?.l || "").trim().toUpperCase(), t = S.canje?.pol?.[sg]; if (!t) return "";
  const sin = /SIN/i.test(t), pr = canjeProxRecojo();
  return `<span class="chip ${sin ? "rojo" : "verde"} canje-chip" title="Política de canje de droguería (${esc(sg)})${pr ? ` · próximo recojo de canjes: ${pr.toLocaleDateString("es-PE")}` : ""}">${sin ? "🚫 Sin canjes" : `🔄 Canje: ${esc(t.toLowerCase())} antes del venc.`}</span>`; }
// CANJE DE UN LOTE: fecha límite = vencimiento − N meses de la política; cuál es el último recojo que llega antes de esa fecha
const canjeRecojos = () => { const R = S.canje?.rec || {}, h = new Date(), hoy = new Date(h.getFullYear(), h.getMonth(), h.getDate()), l = [];
  for (let i = 0; i < 48; i++) { const d = new Date(h.getFullYear(), h.getMonth() + i, 1), dia = +R[d.getMonth() + 1]; if (dia) { const f = new Date(d.getFullYear(), d.getMonth(), dia); if (f >= hoy) l.push(f); } } return l; };
const fDMY = d => d.toLocaleDateString("es-PE", { day: "2-digit", month: "2-digit", year: "numeric" });
function canjeLote(c, fv) { const sg = String(prodCat(c)?.l || "").trim().toUpperCase(), t = S.canje?.pol?.[sg]; if (!t) return { k: "", t: "–", tx: "sin política" };
  if (/SIN/i.test(t)) return { k: "sin", t: "🚫 Sin canjes", tx: "Sin canjes" };
  const n = +(/(\d+)\s*MES/i.exec(t) || [])[1]; if (!n || !/^\d{4}-\d{2}-\d{2}$/.test(fv || "")) return { k: "", t: esc(t.toLowerCase()), tx: t.toLowerCase() };
  const [y, m, d] = fv.split("-").map(Number), lim = new Date(y, m - 1 - n, d), h = new Date(), hoy = new Date(h.getFullYear(), h.getMonth(), h.getDate());
  const rs = canjeRecojos(), ult = rs.filter(r => r <= lim).pop(), prox = rs[0], pl = `${n} ${n === 1 ? "mes" : "meses"}`;
  if (lim < hoy) return { k: "paso", t: `❌ Pasó el plazo (${pl}: hasta ${fDMY(lim)})`, tx: `Pasó el plazo (hasta ${fDMY(lim)})`, lim };
  if (!ult) return { k: "ya", t: `⚠ Canjear YA: el plazo vence el ${fDMY(lim)}, antes del próximo recojo${prox ? ` (${fDMY(prox)})` : ""}`, tx: `Canjear ya (plazo ${fDMY(lim)})`, lim };
  if (ult === prox) return { k: "ult", t: `🔄 Último recojo: ${fDMY(ult)} (plazo ${fDMY(lim)})`, tx: `Último recojo ${fDMY(ult)}`, lim, ult };
  return { k: "ok", t: `Canje hasta ${fDMY(lim)} · último recojo ${fDMY(ult)}`, tx: `Hasta ${fDMY(lim)} (último recojo ${fDMY(ult)})`, lim, ult }; }
async function leerCanje(a) { XLSX ??= await import("https://cdn.jsdelivr.net/npm/xlsx@0.18.5/+esm");
  const wb = XLSX.read(await a.arrayBuffer()), hp = wb.SheetNames.find(n => /POLIT/i.test(n)) || wb.SheetNames[0], hr = wb.SheetNames.find(n => /PROGRAM|RECOJO/i.test(n));
  const pol = {}; for (const r of XLSX.utils.sheet_to_json(wb.Sheets[hp], { header: 1, defval: "", raw: false })) for (let i = 0; i + 1 < r.length; i += 2) { const k = String(r[i] || "").trim().toUpperCase(), v = String(r[i + 1] || "").trim().toUpperCase().replace(/\s+/g, " ");
    if (k && /MES|SIN/.test(v) && !/POLITICA/.test(k)) pol[k] = v; }
  const M = ["ENERO", "FEBRERO", "MARZO", "ABRIL", "MAYO", "JUNIO", "JULIO", "AGOSTO", "SETIEMBRE", "OCTUBRE", "NOVIEMBRE", "DICIEMBRE"], rec = {};
  if (hr) for (const r of XLSX.utils.sheet_to_json(wb.Sheets[hr], { header: 1, defval: "", raw: true })) { const m = M.indexOf(norm(r[0] || "").replace("SEPTIEMBRE", "SETIEMBRE")); if (m >= 0 && +r[1] > 0) rec[m + 1] = Math.round(+r[1]); }
  if (!Object.keys(pol).length) throw new Error("no se encontraron laboratorios con su política (sigla y «N MESES» / «SIN CANJES»)");
  return { pol, rec }; }
function escucharLabPol() { if (S.labPolSub) return; S.labPolSub = true;
  S.subs.push(onSnapshot(doc(db, "proy_config", "lab_politica"), d => { if (S.labGuardando) return; let o = {}; try { o = JSON.parse(d.data()?.datos || "{}"); } catch {}
    S.labPol = new Map(Object.entries(o)); S.labPolT = d.data()?.actualizado || ""; S.labIdxN = null; if (S.vista === "vDab") labPintar(); }, () => { S.labPolSub = false; }));
  S.subs.push(() => { S.labPolSub = false; }); }
const labGuardar = () => { clearTimeout(S.labTm); $("labMarca").textContent = "guardando…"; S.labGuardando = true; S.labIdxN = null;
  S.labTm = setTimeout(async () => { try { await setDoc(doc(db, "proy_config", "lab_politica"), { tipo: "lab_politica", datos: JSON.stringify(Object.fromEntries(S.labPol || [])), actualizado: new Date().toISOString(), por: S.perfil?.nombre || S.perfil?.usuario || "" });
    $("labMarca").textContent = "✓ guardado"; } catch (e) { $("labMarca").textContent = ""; avisar(e); } finally { setTimeout(() => { S.labGuardando = false; }, 1500); } }, 600); };
// la política del laboratorio de un producto: por el código del laboratorio (catálogo) y, si no, por el nombre
function labPolDe(c) { if (!S.labPol?.size) return null; const pc = prodCat(c); if (!pc) return null;
  const k = String(pc.l || "").trim().toUpperCase(); if (k && S.labPol.has(k)) return S.labPol.get(k);
  if (!S.labIdxN) S.labIdxN = new Map([...S.labPol.values()].map(e => [norm(e.n || "").replace(/[^A-Z0-9]+/g, " ").trim(), e]));
  return S.labIdxN.get(norm(pc.ln || "").replace(/[^A-Z0-9]+/g, " ").trim()) || null; }
// lee el comentario libre y lo pasa a la forma estándar (después se puede corregir a mano)
function labClasificar(com) { const T = " " + norm(com || "").replace(/[^A-Z0-9 ]+/g, " ").replace(/\s+/g, " ") + " ", tags = [], has = r => r.test(T);
  const sinRM = has(/ (NO HAY|SIN|NO TIENE|NO CUENTA CON|NO SE TIENE|TENDRA) RM /);
  if (!sinRM && has(/ RM | REPRESENTANTE /)) tags.push("RM");
  if (has(/ OTC | CONSUMO /)) tags.push("OTC");
  if (has(/PRESCRI|PRESCRIC|DESCRICPION|RECETA|RECOMEN\w* (E)?MEDICA/) && !has(/ NADA (POR |X )?(PRESCRI|RECETA)/)) tags.push("PRES");
  if (has(/VISIT/)) tags.push("VIS");
  if (has(/COMISION|COMISONA|COMISIONALB/) && !has(/ (NO ES|NADA) COMIS/)) tags.push("COM");
  if (has(/ DERMA /)) tags.push("DERMA");
  if (has(/GENERIC/)) tags.push("GEN");
  if (has(/ APOYO /)) tags.push("APOYO");
  const dem = has(/DEMAN|DEMNADA|MEANDA/) && !has(/ NADA (POR |X )?DEMANDA/), hist = has(/HISTORIC/), demHist = has(/DEMANDA HISTORICA/), siempre = has(/ REAL SE ENVIA | SE ENVIA A REAL /) ? ["ALMACEN PRINCIPAL"] : [];   // REAL = ALMACEN PRINCIPAL
  let modo = "historico";
  if (has(/ NO ATENDER /)) modo = "no";
  else if (tags.includes("APOYO") || has(/ A SOLICITUD /) && !dem) modo = "solicitud";
  else if (has(/ SE ENVIA A TODOS /)) modo = "todos";
  else if (dem && !demHist) modo = "demanda";
  else if (hist || demHist) modo = "historico";
  else if (tags.includes("RM") || tags.includes("VIS")) modo = "rm";
  else if (tags.includes("PRES")) modo = "demanda";   // sale con receta: se envía lo que se vende
  else if (has(/ DE VEZ EN CUANDO | VERIFICA SI SE REQUIERE /)) modo = "solicitud";
  if (siempre.length && modo === "historico") modo = "solicitud";   // «Real se envía, lo demás a solicitud / según indicación»
  return { modo, tags, siempre }; }
const labChip = (lp, corto2) => lp ? `<span class="chip lp-${lp.m}" title="${esc((LAB_MODOS[lp.m] || [])[1] || "")}${lp.t?.length ? " · " + lp.t.map(t => LAB_TAGS[t] || t).join(", ") : ""}${lp.com ? "\n" + lp.com : ""}">${(LAB_MODOS[lp.m] || ["🏷️"])[0]} ${esc(corto2 ? ((LAB_MODOS[lp.m] || [, lp.m])[1]).replace(/ \(.*\)/, "") : (LAB_MODOS[lp.m] || [, lp.m])[1])}</span>${(lp.t || []).filter(t => t !== "RM" || lp.m !== "rm").map(t => `<span class="chip lp-t">${esc(LAB_TAGS[t] || t)}</span>`).join("")}` : '<span class="chip lp-sin" title="Este laboratorio no está en la lista de laboratorios">sin política</span>';
function labVis() { const q = norm($("labQ").value).trim(), m = $("labModoF").value;
  return [...(S.labPol || new Map()).values()].filter(e => (!q || norm(`${e.c} ${e.n} ${e.com}`).includes(q)) && (!m || e.modo === m)).sort((a, b) => String(a.n).localeCompare(String(b.n), "es")); }
function labPintar() {
  if (!$("labTabla")) return; const a = document.activeElement; if (a && $("labTabla").contains(a) && /INPUT|TEXTAREA|SELECT/.test(a.tagName)) { if (!a.dataset.esperaRep) { a.dataset.esperaRep = "1"; a.addEventListener("blur", () => setTimeout(labPintar, 0), { once: true }); } return; }
  const all = [...(S.labPol || new Map()).values()], cuenta = m => all.filter(e => e.modo === m).length;
  $("labNum").textContent = S.labPol ? `${nf(all.length)} laboratorios · ` + Object.entries(LAB_MODOS).map(([k, [ic]]) => `${ic} ${cuenta(k)}`).join(" · ") : "cargando…";
  const sucs = FARMACIAS.filter(f => /^ALMACEN /.test(f)), l = labVis();
  $("labTabla").innerHTML = `<thead><tr><th>Código</th><th>Laboratorio</th><th>Cómo se atiende</th><th>Etiquetas</th><th>Siempre reciben<br><small>(sucursales con envío normal)</small></th><th>Comentario</th><th></th></tr></thead><tbody>` +
    (l.length ? l.map(e => `<tr data-lab="${esc(e.c)}"><td><b>${esc(e.c)}</b></td><td><input class="lab-n" data-ln value="${esc(e.n || "")}"></td>
      <td><select data-lm>${Object.entries(LAB_MODOS).map(([k, [ic, t]]) => `<option value="${k}"${e.modo === k ? " selected" : ""}>${ic} ${esc(t)}</option>`).join("")}</select></td>
      <td class="lab-tags">${Object.entries(LAB_TAGS).map(([k, t]) => `<label class="lab-t${e.tags?.includes(k) ? " act" : ""}"><input type="checkbox" data-lt="${k}"${e.tags?.includes(k) ? " checked" : ""}>${esc(t)}</label>`).join("")}</td>
      <td><details class="lab-s"><summary>${e.siempre?.length ? e.siempre.map(f => esc(corto(f))).join(", ") : '<span class="muted">ninguna</span>'}</summary>${sucs.map(f => `<label><input type="checkbox" data-ls="${esc(f)}"${e.siempre?.includes(f) ? " checked" : ""}> ${esc(corto(f))}</label>`).join("")}</details></td>
      <td><textarea data-lc rows="2">${esc(e.com || "")}</textarea></td><td><button type="button" class="ab-x" data-ldel title="Quitar este laboratorio">✕</button></td></tr>`).join("")
      : `<tr class="vacia"><td colspan="7">${S.labPol?.size ? "Nada con estos filtros." : "Todavía no hay laboratorios: suba su Excel (Código, Nombre, Comentario) con «📥 Importar Excel»."}</td></tr>`) + "</tbody>"; }
const labCambia = (c, fn) => { const e = S.labPol?.get(c); if (!e) return; fn(e); e.por = S.perfil?.nombre || S.perfil?.usuario || ""; e.fecha = new Date().toISOString(); labGuardar(); };
$("labTabla").addEventListener("change", e => { const tr = e.target.closest("[data-lab]"); if (!tr) return; const c = tr.dataset.lab, t = e.target;
  if (t.matches("[data-lm]")) labCambia(c, x => { x.modo = t.value; });
  else if (t.matches("[data-lt]")) labCambia(c, x => { const s = new Set(x.tags || []); t.checked ? s.add(t.dataset.lt) : s.delete(t.dataset.lt); x.tags = [...s]; });
  else if (t.matches("[data-ls]")) labCambia(c, x => { const s = new Set(x.siempre || []); t.checked ? s.add(t.dataset.ls) : s.delete(t.dataset.ls); x.siempre = [...s]; });
  else if (t.matches("[data-lc]")) labCambia(c, x => { x.com = t.value.trim(); });
  else if (t.matches("[data-ln]")) labCambia(c, x => { x.n = t.value.trim(); });
  setTimeout(labPintar, 0); });
$("labTabla").addEventListener("click", e => { const b = e.target.closest("[data-ldel]"); if (!b) return; const c = b.closest("[data-lab]").dataset.lab;
  if (!confirm(`¿Quitar el laboratorio ${c} – ${S.labPol.get(c)?.n || ""} de la lista?`)) return; S.labPol.delete(c); labGuardar(); labPintar(); });
$("labQ").addEventListener("input", labPintar); $("labModoF").addEventListener("change", labPintar);
$("labNuevo").addEventListener("click", () => { if (!S.labPol) return toast("Espere a que cargue la lista.");
  const c = (prompt("Código del laboratorio (como en el catálogo, ej. ABBO):") || "").trim().toUpperCase(); if (!c) return;
  if (S.labPol.has(c)) return toast("Ese código ya está en la lista.");
  const n = (prompt("Nombre del laboratorio:", S.catalogo.find(p => String(p.l).toUpperCase() === c)?.ln || "") || "").trim();
  S.labPol.set(c, { c, n, modo: "historico", tags: [], siempre: [], com: "", por: S.perfil?.nombre || "", fecha: new Date().toISOString() }); labGuardar(); $("labQ").value = c; labPintar(); });
$("canjeImp").addEventListener("change", async e => { const a = e.target.files[0]; e.target.value = ""; if (!a) return;
  try { const { pol, rec } = await leerCanje(a), n = Object.keys(pol).length;
    if (!confirm(`Se leyeron las políticas de canje de ${n} laboratorios${Object.keys(rec).length ? ` y ${Object.keys(rec).length} fechas de recojo` : ""} de «${a.name}».\nSe reemplaza lo anterior. ¿Guardar?`)) return;
    await setDoc(doc(db, "proy_config", "canje"), { pol, rec, archivo: a.name, subido: new Date().toISOString(), por: S.perfil?.nombre || S.perfil?.usuario || "" });
    toast(`✓ Políticas de canje guardadas: ${n} laboratorios.`); escucharCanje();
  } catch (x) { alert("No se pudo leer: " + (x.message || x)); } });
$("labImp").addEventListener("change", async e => { const a = e.target.files[0]; e.target.value = ""; if (!a) return;
  try { XLSX ??= await import("https://cdn.jsdelivr.net/npm/xlsx@0.18.5/+esm");
    const wb = XLSX.read(await a.arrayBuffer()), f = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: "", raw: false });
    const h = (f[0] || []).map(x => norm(x)), iC = h.findIndex(x => /COD/.test(x)), iN = h.findIndex(x => /NOMBRE|LABORATORIO/.test(x)), iM = h.findIndex(x => /COMENT|OBSERV/.test(x));
    if (iC < 0 || iN < 0) throw new Error("la primera fila debe tener las columnas Código y Nombre (y Comentario)");
    const nuevos = f.slice(1).map(r => ({ c: String(r[iC] || "").trim().toUpperCase(), n: String(r[iN] || "").trim().replace(/\s+/g, " "), com: iM >= 0 ? String(r[iM] || "").trim().replace(/\s+/g, " ") : "" })).filter(r => r.c);
    if (!nuevos.length) throw new Error("no tiene laboratorios");
    const ya = nuevos.filter(r => S.labPol?.has(r.c)).length;
    if (!confirm(`Se leyeron ${nuevos.length} laboratorios de «${a.name}».\n${ya ? `${ya} ya están en la lista: se actualizan con lo del Excel (y se vuelven a clasificar).\n` : ""}El comentario de cada uno se pasa solo a «Cómo se atiende» y «Etiquetas»; después puede corregirlo a mano.\n\n¿Importar?`)) return;
    S.labPol ||= new Map(); const ahora = new Date().toISOString(), por = S.perfil?.nombre || S.perfil?.usuario || "";
    for (const r of nuevos) S.labPol.set(r.c, { c: r.c, n: r.n, com: r.com, ...labClasificar(r.com), por, fecha: ahora });
    labGuardar(); labPintar(); toast(`✓ ${nuevos.length} laboratorios importados. Revise «Cómo se atiende» de cada uno.`);
  } catch (x) { alert("No se pudo leer: " + (x.message || x)); } });
$("labXls").addEventListener("click", () => { const l = labVis(); if (!l.length) return toast("No hay laboratorios para descargar.");
  excelDe(l.map(e => ({ "Código": e.c, Laboratorio: e.n, "Cómo se atiende": (LAB_MODOS[e.modo] || [, e.modo])[1], Etiquetas: (e.tags || []).map(t => LAB_TAGS[t] || t).join(", "), "Siempre reciben": (e.siempre || []).map(corto).join(", "), Comentario: e.com || "" })), "Laboratorios", "laboratorios_como_se_atiende"); });
S.dab = { res: null, dec: new Map(), suc: "", un: null, kp: new Map(), modo: "rev" };
const dabId = f => "dab_" + norm(f).replace(/[^A-Z0-9]+/g, "_");
function dabEscuchar(f) {
  if (S.dab.suc === f && S.dab.un) return; S.dab.un?.(); S.dab.suc = f; S.dab.dec = new Map();
  S.dab.un = onSnapshot(doc(db, "proy_config", dabId(f)), d => { if (S.dab.guardando) return; let l = []; try { l = JSON.parse(d.data()?.datos || "[]"); } catch {}
    S.dab.dec = new Map(l); S.dab.decT = d.data()?.actualizado || ""; S.dab.tope = +d.data()?.tope || 0; $("dabTope").value = S.dab.tope || ""; pintarDab(); }, () => {});
  S.subs.push(() => { S.dab.un?.(); S.dab.un = null; S.dab.suc = ""; });
}
const dabGuardar = () => { clearTimeout(S.dab.tm); $("dabMarca").textContent = "guardando…"; S.dab.guardando = true;
  S.dab.tm = setTimeout(async () => { try { await setDoc(doc(db, "proy_config", dabId(S.dab.suc)), { tipo: "dab", suc: S.dab.suc, snap: S.dab.res?.id || "", tope: dabTopeD(), datos: JSON.stringify([...S.dab.dec]), actualizado: new Date().toISOString() });
    $("dabMarca").textContent = "✓ guardado"; } catch (e) { $("dabMarca").textContent = ""; avisar(e); } finally { setTimeout(() => { S.dab.guardando = false; }, 1500); } }, 700); };
// opt (para «Todas las sucursales»): { f, ctx: {} compartido entre sucursales, filtro: c => bool, noGuardar, est, D, N }
// VENCIMIENTOS del producto en droguería (del último reporte de lotes subido): «01/03/2027 (lote 100195: 4)» del más próximo al más lejano
const lotesDe = c => (S.lot?.filas || []).filter(r => String(r[0]) === String(c) && ((+r[5] || 0) > 0 || (+r[6] || 0) > 0)).sort((a, b) => String(a[4]).localeCompare(String(b[4])));
function lotNota(c) { const l = lotesDe(c); if (!l.length) return null; const hoy = fLoc(new Date()).slice(0, 10);
  const t = l.slice(0, 6).map(r => { const fv = String(r[4] || ""), d = /^\d{4}-\d{2}-\d{2}$/.test(fv) ? Math.round((new Date(fv) - new Date(hoy)) / 864e5) : null;
    return `${d != null && d < 0 ? "❌ vencido " : d != null && d <= 90 ? "⚠ " : ""}${fv ? fv.split("-").reverse().join("/") : "sin fecha"} (lote ${r[3]}: ${nf(+r[5] || 0)}${+r[6] ? " + " + nf(+r[6]) + " fr" : ""})`; }).join(" · ");
  return { k: "lot", t: "📅 Vencimientos en droguería: " + t + (l.length > 6 ? ` · y ${l.length - 6} lotes más` : ""), q: "" }; }
// ÚLTIMA ATENCIÓN CERRADA de la sucursal: por producto, lo que tenía, lo que vendía y lo que se le envió (lo decidido al cerrar)
async function dabPrevia(f) { const l = (await dabLista(f)).filter(e => e.cerrada).sort((a, b) => String(a.fecha).localeCompare(String(b.fecha))), e = l[l.length - 1]; if (!e) return null;
  const K = dabK(f), ds = await Promise.all(Array.from({ length: e.partes || 1 }, (_, i) => getDoc(doc(db, "proy_config", `dabs_${K}_${e.id}_${i}`)))), dd = await getDoc(doc(db, "proy_config", `dabd_${K}_${e.id}`));
  const filas = ds.flatMap(d => { try { return JSON.parse(d.data()?.datos || "[]"); } catch { return []; } }); let dec = new Map(); try { dec = new Map(JSON.parse(dd.data()?.datos || "[]")); } catch {}
  const M = new Map(); for (const y of filas) { const d = dec.get(y.c), ok = d && (d.fecha || "") >= e.fecha && d.de !== "ok";
    M.set(y.c, { st: +y.st || 0, ven: +y.ven || 0, fc: +y.fc || 0, q: ok ? (d.de === "no" ? 0 : +d.q || 0) : +y.sug || 0, cam: !!ok, sug: +y.sug || 0 }); }
  return { e, M, hasta: e.hasta, N: +e.N || 30 }; }
// espera el reporte de lotes (si no se puede leer o no hay, sigue sin él)
async function lotListo() { try { escucharLot(); for (let i = 0; i < 100 && !S.lot; i++) await new Promise(r => setTimeout(r, 100)); } catch {} }
const DIAS_ROT = 5;   // «¿rotó lo enviado?» solo se evalúa cuando el envío tiene al menos estos días
async function dabCalcular(opt = {}) {
  if (opt instanceof Event) opt = {};
  const f = opt.f || $("dabSuc").value; if (!f || f === "*") return toast("Elija la sucursal.");
  const ab = opt.f ? null : (S.dab.lista || []).find(e => !e.cerrada); if (ab && !confirm(`Ya hay una atención ABIERTA calculada el ${dabFh(ab.fecha)}. ¿Calcular de nuevo con los datos de hoy? Se reemplaza lo guardado de esa atención y empieza de cero: los números que usted cambió en ese cálculo NO pasan al nuevo.`)) return;
  const D = opt.D || Math.max(1, Math.round(+$("dabDias").value || 30)), N = opt.N || Math.max(1, Math.round(+$("dabN").value || 30)), est = opt.est || (t => $("dabEst").textContent = t);
  let o = null, w = null, P;
  await lotListo();
  if (opt.ctx?.o) ({ o, w, P } = opt.ctx); else {
  const fr = $("fichaFrame"); if (!fr.src) fr.src = "proyeccion.html?solo=ficha&v=" + VERSION_PROY;
  est("Leyendo el historial de ventas…");
  for (let i = 0; i < 240 && !o; i++) { try { w = fr.contentWindow; o = w?.planDatos?.(); } catch {} if (!o) await new Promise(ok => setTimeout(ok, 500)); }
  if (!o) return est("No se pudo leer el historial. Intente de nuevo en unos segundos.");
  S.rpVtasOk = true;
  if (!S.karStock) est("Leyendo el stock del kardex…"); for (let i = 0; i < 60 && !S.karStock; i++) await new Promise(ok => setTimeout(ok, 500));
  est("Leyendo urgencias, notas y el criterio del módulo de la sucursal…");
  try { await Promise.race([S.pedListo, new Promise(ok => setTimeout(ok, 8000))]); } catch {}
  try { await Promise.race([w.prepAtencion?.(), new Promise(ok => setTimeout(ok, 15000))]); } catch {}
  // los ENVÍOS del kardex (último envío a la sucursal, urgencias que llegaron): se espera a que terminen de leerse (hasta 3 minutos)
  if (!S.sg.env && !S.sg.cargando) sgCargarEnvios().catch(() => {});
  for (let i = 0; i < 360 && !S.sg.env; i++) { est("Leyendo los envíos del kardex… " + ($("sgEst").textContent.match(/\d+ %/)?.[0] || "")); await new Promise(ok => setTimeout(ok, 500)); }
  est("Calculando…"); await new Promise(ok => setTimeout(ok, 30));
  try { P = plCalcular(o, 0, D); } catch (e) { console.error(e); return est("Error al calcular: " + (e.message || e)); }
  if (opt.ctx) Object.assign(opt.ctx, { o, w, P }); }
  const pl = new Map(P.filas.filter(x => x.f === f).map(x => [x.c, x])), otros = new Map();
  for (const x of P.filas) if (x.f !== f && x.nec > 0) (otros.get(x.c) || otros.set(x.c, []).get(x.c)).push(x);
  let mod = new Map(); try { mod = new Map((w.atencionSuc?.(f) || []).map(r => [r.c, r])); } catch {}
  // REPORTE automático: lo vendido en los últimos N días llevado a los D días que se atiende, menos el stock de hoy
  const hasta = o.dias?.hasta || fLoc(new Date()).slice(0, 10), dd = new Date(hasta + "T12:00:00"); dd.setDate(dd.getDate() - (N - 1)); const desde = fLoc(dd).slice(0, 10);
  const prod = new Map(o.p.map(p => [p.c, p])), stk = c => +(S.karStock?.[c]?.[f]?.[0] || 0), rep = new Map(); let cubre = true;
  for (const p of o.p) { let v = null; try { v = w.ventaDesde(p.c, f, desde); } catch {} if (!v) continue; if (v.cubre === false) cubre = false; if (v.q > 0) rep.set(p.c, { v: v.q, q: redPed(v.q * D / N - stk(p.c)) }); }
  // URGENCIAS de la sucursal (los días de Atención) y ASIGNACIONES de reparto pendientes: van sí o sí
  // (Daniel: las de los últimos 60 días que SIGUEN pendientes: no las atendidas, ni las parciales que no vendieron lo que llegó, ni las que ya tienen stock)
  const UO = URG_DAB(), desdeU = Date.now() - UO.dias * 864e5, urg = new Map();
  for (const d of S.ped?.datos || []) if (d.suc === f && d.cod && d.f && +d.f >= desdeU && !urg.has(d.cod)) { const ue = urgEst(f, d.cod, UO); urg.set(d.cod, ue && (ue.est === "falta" || ue.est === "parcial") && ue.pend > 0 ? ue : null); }
  for (const [c, ue] of [...urg]) if (!ue) urg.delete(c);
  const asig = new Map(), d60 = fLoc(new Date(Date.now() - 60 * 864e5)).slice(0, 10);
  for (const a of S.asig || []) { if (a.suc !== f || !a.cod || !a.fecha || a.fecha < d60) continue;
    const llego = (S.sg.env?.get(f + "|" + a.cod) || []).filter(e => e.fecha >= a.fecha).reduce((s2, e) => s2 + e.q, 0), pend = Math.max(0, Math.ceil((+a.q || 1) - llego - 1e-9)); if (pend > 0) asig.set(a.cod, Math.max(asig.get(a.cod) || 0, pend)); }
  const cods = new Set([...[...pl.values()].filter(x => x.nec > 0 || x.regla?.length).map(x => x.c), ...[...rep].filter(([, r]) => r.q > 0).map(([c]) => c),
    ...[...mod.values()].filter(r => r.pide > 0).map(r => r.c), ...urg.keys(), ...asig.keys()]);
  for (const p of o.p) if (rpNotas(f, p.c, UO).some(n => n.k !== "urg urg-ok")) cods.add(p.c);   // una urgencia ya resuelta sola no lo trae a la lista
  // NOTAS DE VENTA (Ventas sucursales): lo que vendió sin tener stock en los últimos 90 días
  escucharVns(); for (let i = 0; i < 20 && !S.vns.l; i++) await new Promise(ok => setTimeout(ok, 250)); const vnsD = vnsDemanda(f); for (const k of vnsD.keys()) cods.add(k);
  // lo que en la última atención cerrada TENÍA stock y hoy está en 0: se revisa siempre (el pronóstico falló)
  const apr = await aprLeer(f, hasta); for (const [c, k] of apr) if (k >= APR_MIN && rep.has(c)) cods.add(c);
  let prev = null; if (!opt.noGuardar) { est("Revisando la última atención cerrada…"); try { prev = await dabPrevia(f); } catch {} }
  if (prev) for (const [c, pv] of prev.M) if (pv.st > 0 && stk(c) <= 0.01) cods.add(c);
  // EN CERO y alguna vez lo vendió (aunque sea una fracción, hace años): tiene que volver a tener (al menos 1)
  const vendioAlgo = c => { const p = prod.get(c); return !!(p && ((p.hf?.[f] || []).some(v => v > 0) || (p.dv?.[f] || []).some(([, q]) => q > 0))); };
  for (const p of o.p) if (stk(p.c) <= 0.01 && vendioAlgo(p.c)) cods.add(p.c);
  if (opt.filtro) for (const c of [...cods]) if (!opt.filtro(c, prodCat(c)?.n || prod.get(c)?.n || "")) cods.delete(c);   // con comentario: también (aunque sea 0), para revisarlo
  const filas = [];
  for (const c of cods) {
    const x = pl.get(c), p = prod.get(c), pc = prodCat(c), r = rep.get(c), m = mod.get(c), u = urg.get(c) || null;
    let fj = null; try { fj = w.cantFija?.(f, c) ?? null; } catch {}
    const fjFalta = fj != null ? Math.max(0, Math.ceil(fj - stk(c) - 1e-9)) : null;
    const qP = x ? x.nec : 0, qR = r ? r.q : 0, qM = fj != null ? fjFalta : m ? m.pide : 0, por = []; let qb = "";
    let rec = qP, de = "Planificador";
    const noNota = x?.regla?.some(t => /no se pide/.test(t));
    const bloq = x?.regla?.some(t => /^(⛔|🚫)/.test(t));   // solo un bloqueo frena la urgencia (un reemplazo no: puede que ya haya)
    const posNota = !noNota && x?.regla?.some(t => /^🗒️/.test(t));   // una nota reciente que pide atenderlo («sí se requiere», «atender», «al menos…»)
    if (noNota && u && u.est !== "ok" && u.pend > 0 && !bloq) { rec = u.pend; de = "Urgencia"; por.push(`⚡ urgencia pendiente (falta ${u.pend}): va aunque una nota anterior decía que no`); }
    else if (noNota) { rec = 0; de = "Notas / bloqueo"; por.push(x.regla.find(t => /no se pide/.test(t))); }
    else {
      // CÓMO SE ATIENDE SU LABORATORIO (lista de laboratorios): por demanda, a solicitud, a todas, con RM…
      const lp = labPolDe(c), sie = !!lp?.siempre?.includes(f), md = lp ? (sie ? "historico" : lp.modo) : null, alMenos = x?.regla?.some(t => /al menos/.test(t));
      let labHecho = false;
      if (sie) por.push(`🏷️ ${corto(f)} siempre recibe de este laboratorio: se atiende por histórico`);
      if (md === "demanda" || md === "solicitud" || md === "no") { labHecho = true;
        const dem = qR > 0 && qM > 0 ? Math.max(1, Math.round((qR + qM) / 2)) : qR || qM, antes = rec;
        rec = md === "demanda" ? dem : md === "solicitud" ? qM : 0; if (alMenos && qP > rec) rec = qP;
        if (md === "solicitud" && posNota && !(rec > 0)) { rec = Math.max(qR, qP, 1); por.push(`🗒️ la sucursal lo pidió en una nota: cuenta como solicitud (${rec})`); }
        de = md === "demanda" ? "Demanda (lab.)" : md === "solicitud" ? "A solicitud (lab.)" : "No atender (lab.)";
        por.push(md === "demanda" ? `🛒 laboratorio POR DEMANDA: se envía lo que vendió / lo que pide la sucursal (${rec}), no el colchón del planificador${antes !== rec ? ` (daba ${antes})` : ""}`
          : md === "solicitud" ? `✋ laboratorio A SOLICITUD: solo si la sucursal lo pide${qM > 0 ? ` (pide ${qM})` : " (no lo pidió)"}` : "⛔ laboratorio marcado «No atender»");
        if (alMenos && rec === qP && qP > 0) por.push("🗒️ una nota pidió un mínimo: se respeta"); }
      else if (md === "todos" && stk(c) < 1 && !(rec > 0)) { rec = 1; de = "Se envía a todas (lab.)"; labHecho = true; por.push("🏪 laboratorio que se envía a todas: no tiene stock → al menos 1"); }
      if (md === "rm") por.push("👔 laboratorio con RM: lo que rota; confirmar con el representante si cambia algo");
      if (lp?.tags?.includes("COM")) por.push("⭐ laboratorio comisionable");
      if (lp?.com) por.push(`📚 ${lp.com}`);
      if (!labHecho && !(rec > 0) && (qR > 0 || qM > 0)) { rec = qR > 0 && qM > 0 ? Math.max(1, Math.round((qR + qM) / 2)) : qR || qM; de = qR > 0 && qM > 0 ? "Reporte y módulo" : qR > 0 ? "Reporte" : "Módulo";
        por.push(`🟧 el planificador daba 0, pero ${qR > 0 && qM > 0 ? `el reporte dice ${qR} y el módulo ${qM}: el punto medio` : qR > 0 ? `el reporte dice ${qR}` : `el módulo dice ${qM}`}`); }
      // TOPE POR «ATENDER PARA»: lo que se envía + su stock no debe pasar de lo que de verdad vende en D días (con su MEJOR mes de los últimos 3,
      // el ritmo del mes en curso o lo vendido en los últimos N días, lo que sea mayor; +10 %). Urgencias, cantidad fija, asignación, notas con cantidad y
      // notas de venta se suman después y sí pueden pasarlo.
      if (rec > 0 && !alMenos) { let vt0 = null; try { vt0 = w.ventasRes?.(c, f) || null; } catch {}
        const mx = Math.max(0, ...(vt0?.meses || []).map(([, v]) => +v || 0)), act = vt0?.dia >= 10 ? (vt0.sem || []).reduce((a, v) => a + v, 0) / vt0.dia * 30 : 0, rv = r ? r.v / N * 30 : 0;
        const mes = Math.max(mx, act, rv); if (mes > 0) { const top = Math.max(stk(c) < 1 ? 1 : 0, Math.ceil(mes / 30 * D * 1.1 - stk(c) - 1e-9));
          if (rec > top) { por.push(`✂️ atender para ${D} d: vende como máximo ${nf(Math.round(mes * 10) / 10)} al mes → con ${nf(top)} le alcanza ~${D} d (daba ${rec}, le habría alcanzado ~${Math.round((stk(c) + rec) / (mes / 30))} d)`); rec = top; de += " (tope " + D + " d)"; } } }
      // ¿ROTÓ LO ÚLTIMO QUE SE LE ENVIÓ? si desde su último envío vendió menos de la mitad (y aún tiene stock), no se vuelve a enviar
      const ue = dabUltEnv(f, c); if (ue && ue.q > 0 && rec > 0 && stk(c) >= 1 && !alMenos && !posNota) { let vd = null; try { vd = w.ventaDesde(c, f, ue.f)?.q ?? null; } catch {}
        if (vd != null) { const dd = Math.max(0, Math.round((new Date(hasta + "T12:00:00") - new Date(ue.f + "T12:00:00")) / 864e5)), pct = Math.round(vd / ue.q * 100), fe = ue.f.split("-").reverse().join("/");
          if (dd < DIAS_ROT) por.push(`📦 último envío: ${nf(ue.q)} el ${fe} (hace ${dd} d); vendió ${nf(Math.round(vd * 10) / 10)}: es muy reciente para juzgar si rotó (se evalúa desde ${DIAS_ROT} días)`);
          // lo enviado era para D días: en dd días debía venderse su parte (envío × dd / D); «no rotó» = vendió menos de la mitad de ESA parte
          else { const esp = ue.q * Math.min(1, dd / D), r1v = v => nf(Math.round(v * 10) / 10);
            if (vd < esp * .5) { por.push(`📦 último envío: ${nf(ue.q)} el ${fe} (hace ${dd} d), para ${D} d; en ${dd} d debía vender ~${r1v(esp)} y vendió ${r1v(vd)} → no rotó lo enviado: no se vuelve a enviar (daba ${rec})`); rec = 0; de = "No rotó lo enviado"; }
            else por.push(`📦 último envío: ${nf(ue.q)} el ${fe} (hace ${dd} d), para ${D} d; en ${dd} d debía vender ~${r1v(esp)} y vendió ${r1v(vd)} (${pct}% del envío) → sí rota`); } } }
      const nvD = vnsD.get(c); if (nvD) { const fal = Math.ceil(nvD.q - stk(c) - 1e-9);
        por.push(`🧾 ${nvD.n} nota${nvD.n > 1 ? "s" : ""} de venta en 90 días: vendió ${nf(Math.round(nvD.q * 10) / 10)} sin tener stock (${[...nvD.ca].map(([k, n]) => (VNS_CAUSAS[k] || VNS_CAUSAS.otro)[1] + (n > 1 ? " ×" + n : "")).join(", ")})`);
        if (md !== "no" && fal > rec) { rec = fal; de += " + notas de venta"; } }
      // QUIEBRE: en la última atención cerrada tenía stock y hoy está en 0 → por qué (¿subió la demanda?) y se aprende (se envía con el ritmo nuevo)
      const pv = prev?.M.get(c);
      // también lo que AÚN tiene pero, al ritmo de ahora, se le acaba en una semana o menos (el pronóstico decía mucho más)
      if (pv && pv.st > 0 && md !== "no") { const r = v => nf(Math.round(v * 10) / 10), fP = String(prev.hasta || prev.e.fecha).slice(0, 10), fe = fP.split("-").reverse().join("/");
        const dd = Math.max(1, Math.round((new Date(hasta + "T12:00:00") - new Date(fP + "T12:00:00")) / 864e5));
        let vd = null; try { vd = w.ventaDesde(c, f, fP)?.q ?? null; } catch {}
        // lo que de verdad LLEGÓ desde esa atención (envíos del kardex), no lo que se decidió
        const envs = (S.sg?.env?.get(f + "|" + c) || []).filter(e => String(e.fecha).slice(0, 10) > fP), lleg = envs.reduce((a, e) => a + (+e.q || 0), 0);
        const ritA = pv.fc > 0 ? pv.fc : pv.ven / prev.N, esp = ritA * dd, ritN = vd != null && dd >= 3 ? vd / dd : null, st = stk(c);
        const alcP = ritA > 0 ? Math.round((pv.st + pv.q) / ritA) : null, quedan = ritN > 0 ? st / ritN : null;
        const cero = st <= 0.01, pronto = !cero && quedan != null && quedan <= 7 && vd > esp * 1.3 + 0.5;
        if (cero || pronto) {
          const fd = d => String(d).slice(0, 10).split("-").reverse().slice(0, 2).join("/"), ue0 = (S.sg?.env?.get(f + "|" + c) || []).reduce((a, e) => String(e.fecha).slice(0, 10) > a ? String(e.fecha).slice(0, 10) : a, "");
          const causa = [];
          if (pv.q > 0 && S.sg?.env && !(lleg > 0)) causa.push(`se decidió enviarle ${r(pv.q)} y no se envió`);
          if (vd != null && vd > esp * 1.3 + 0.5) causa.push(`vende más de lo normal${esp > 0.05 ? ` (×${(vd / esp).toFixed(1)})` : ""}`);
          else if (cero && vd != null && vd < pv.st + lleg - 0.5) causa.push("no se acabó por ventas: revise traslados, mermas o ajustes");
          else if (vd != null && !causa.length) causa.push("vendió lo normal y lo que tenía no alcanzaba");
          qb = (cero ? "🕳️ SE QUEDÓ SIN STOCK\n" : "⏳ SE VA A QUEDAR SIN STOCK\n") +
            `• El ${fe} (última atención) tenía: ${r(pv.st)}\n` +
            `• Se decidió enviar: ${pv.q > 0 ? r(pv.q) : "nada"}${pv.cam ? ` (cambiado por usted; recomendaba ${r(pv.sug)})` : " (lo recomendado)"}${alcP != null ? ` → el pronóstico decía que le alcanzaba ${alcP} días` : ""}\n` +
            (S.sg?.env ? `• Le llegó: ${lleg > 0 ? `${r(lleg)} (${envs.map(e => fd(e.fecha)).join(", ")})` : `nada${ue0 ? ` (el último envío fue el ${fd(ue0)})` : ""}`}\n` : "") +
            (vd != null ? `• Vendió en ${dd} día${dd === 1 ? "" : "s"}: ${r(vd)} (lo normal: ${r(esp)})\n` : "") +
            (pronto ? `• Hoy tiene: ${r(st)} → al ritmo de ahora le dura ${quedan < 1 ? "menos de 1 día" : `${Math.round(quedan)} día${Math.round(quedan) === 1 ? "" : "s"}`}\n` : "") +
            (causa.length ? `➜ Por qué: ${causa.join(" y ")}` : "");
          por.push(qb);
          // SE APRENDE: con el ritmo de ahora, lo que necesita para los días que se atiende (menos lo que tiene)
          if (ritN && ritN > ritA) { const nr = Math.ceil(ritN * D - st - 1e-9); if (nr > rec) { por.push(`🔁 se aprende: con lo que vende ahora (${r(ritN * 30)} al mes) para ${D} d necesita ${nr} más (daba ${rec})`); rec = nr; de += cero ? " + quiebre" : " + se acaba"; } }
          else if (cero && !(rec > 0) && ritA > 0) { rec = Math.max(1, Math.ceil(ritA * D - 1e-9)); de += " + quiebre"; por.push(`🔁 está en 0 y vende ${r(ritA * 30)} al mes: se repone para ${D} d (${rec})`); } } }
      if (u && u.est !== "ok" && u.pend > rec) { rec = u.pend; de += " + urgencia"; por.push(`⚡ urgencia pendiente: falta ${u.pend}`); }
      if (asig.get(c) > rec) { rec = asig.get(c); de += " + asignación"; por.push(`🚚 asignado para reparto: falta ${asig.get(c)}`); }
      // LO APRENDIDO (🧠 corrida diaria): si en el último mes se quedó sin stock varios días, se le dan más días de seguridad. Solo sube, nunca baja.
      const kq = apr.get(c) || 0;
      if (kq >= APR_MIN && md !== "no" && md !== "solicitud" && !/No rotó/.test(de)) { const rit = (r?.v || 0) / N, ex = kq >= 4 ? 15 : 7, nq = Math.ceil(rit * (D + ex) - stk(c) - 1e-9);
        if (rit > 0 && nq > rec) { por.push(`🧠 aprendido: en el último mes se quedó sin stock ${kq} días (corrida diaria) → ${ex} días más de seguridad: ${nq} (daba ${rec})`); rec = nq; de += " + aprendido"; }
        else if (rit > 0) por.push(`🧠 se quedó sin stock ${kq} días en el último mes (corrida diaria): con lo que va ya le alcanza`); }
    }
    // EN CERO Y YA LO VENDIÓ ANTES (aunque sea una fracción): va al menos 1 para que vuelva a tenerlo.
    // Salvo lo que se decidió no enviar: bloqueo, nota «no», reemplazo, laboratorio «no atender» / «a solicitud», o lo último enviado no rotó.
    { const lp0 = labPolDe(c), md0 = lp0 ? (lp0.siempre?.includes(f) ? "historico" : lp0.modo) : null;
      if (!(rec > 0) && stk(c) <= 0.01 && vendioAlgo(c) && !bloq && !noNota && md0 !== "no" && md0 !== "solicitud" && !/No rotó/.test(de)) {
        rec = 1; de = "En cero (ya lo vendió)"; por.push(`🔴 está en 0 y ya lo vendió antes (aunque sea en fracción): va 1 para que vuelva a tenerlo`); } }
    // CANTIDAD FIJA del Kardex (✋): es una GUÍA de cuánto debe tener la sucursal, no «enviar eso otra vez».
    // Si ya la tiene, no suma nada (va lo calculado). Si le falta, se completa hasta esa cantidad, salvo que lo último enviado no rotó.
    // Si hay movimiento y lo calculado pide más, va lo calculado.
    if (fj != null && !bloq) { const d0 = rec;
      if (fjFalta <= 0) por.push(`✋ cantidad fija en el Kardex: ${nf(fj)}; ya tiene ${nf(Math.round(stk(c) * 10) / 10)} → no hace falta completar${d0 > 0 ? ` (va lo calculado: ${nf(d0)})` : ""}`);
      else if (/No rotó/.test(de)) por.push(`✋ cantidad fija en el Kardex: ${nf(fj)} (le faltan ${nf(fjFalta)}), pero lo último enviado no rotó → no se completa`);
      else if (rec < fjFalta) { por.push(`✋ cantidad fija en el Kardex: ${nf(fj)}; tiene ${nf(Math.round(stk(c) * 10) / 10)} → se completa con ${nf(fjFalta)} (lo calculado daba ${nf(d0)})`); rec = fjFalta; de = "Cantidad fija (Kardex)"; }
      else por.push(`✋ cantidad fija en el Kardex: ${nf(fj)}; con su movimiento lo calculado pide más (${nf(rec)}) → va lo calculado`); }
    const lpF = labPolDe(c);
    filas.push({ qb, lp: lpF ? { m: lpF.siempre?.includes(f) ? "historico" : lpF.modo, t: lpF.tags || [], com: lpF.com || "" } : null, c, n: x?.n || p?.n || pc?.n || c, l: pc?.ln || "", x, st: stk(c), drog: rpDrog(c) ?? 0, qP, qR, qM, ven: r?.v || 0, rec, de, por, u, nota: m?.nota || "", forz: de.startsWith("Rep") || de.startsWith("Mód") });
  }
  // lo que alcanza de droguería para esta sucursal: reparto con las demás (lo del planificador para ellas), primero la que se quedaría sin stock antes
  for (const y of filas) { y.puede = 0; y.otras = otros.get(y.c) || []; if (!(y.rec > 0)) continue; const d = Math.max(0, Math.floor(y.drog + 1e-9)), l = [{ me: true, stk: y.st, fc: y.x?.fc || y.rec / D, nec: y.rec, env: 0 }, ...y.otras.map(z => ({ z, stk: z.stk, fc: z.fc, nec: z.nec, env: 0 }))];
    if (l.reduce((a, z) => a + z.nec, 0) <= d) { y.puede = y.rec; y.alc = true; continue; }
    let q = d; while (q > 0) { let b = null, bc = Infinity; for (const z of l) { if (z.env >= z.nec) continue; const cv = (z.stk + z.env) / Math.max(z.fc, 1e-6); if (cv < bc) { bc = cv; b = z; } } if (!b) break; b.env++; q--; }
    y.puede = l[0].env; y.alc = false; y.rep = l.slice(1).filter(z => z.nec > 0).map(z => ({ f: z.z.f, env: z.env, nec: z.nec, stk: z.stk })); }
  const r1 = v => Math.round((+v || 0) * 10) / 10;
  for (const y of filas) { y.sug = Math.min(y.rec, y.puede);
    // se CONGELA todo lo que se evaluó (ventas, notas, por qué): lo guardado no cambia después
    try { y.vt = w.ventasRes(y.c, f) || null; } catch { y.vt = null; }
    y.nt = rpNotas(f, y.c, UO).map(n => ({ k: n.k, t: n.t, q: n.q || "" }));
    if (y.qb) y.nt.unshift({ k: "qb", t: y.qb, q: "" }); else delete y.qb;
    { const ln = lotNota(y.c); if (ln) y.nt.push(ln); }
    if (y.nota) { const tx = y.nt.some(n => n.k === "ref") ? y.nota.replace(/^🆕 nuevo: se reparte como [^·]*(· )?/, "").trim() : y.nota; if (tx) y.nt.push({ k: "mod", t: "🏪 Módulo de la sucursal: " + tx, q: "" }); } y.pq = [...(y.x ? plPorque(y.x) : []), ...y.por, ...(y.nota ? [`🏪 módulo: ${y.nota}`] : [])];
    y.ue = dabUltEnv(f, y.c); y.fc = y.x?.fc ?? null; y.st = r1(y.st); y.drog = r1(y.drog); y.ven = r1(y.ven); delete y.x; delete y.otras; delete y.por; }
  if (opt.noGuardar) return { f, D, N, filas, hasta, desde, cubre };
  est("Guardando la atención…");
  try { await dabGuardarSnap({ f, D, N, filas, hasta, desde, cubre }); } catch (e) { avisar(e); est("No se pudo guardar la atención: " + (e.message || e)); return; }
  dabEscuchar(f); dabEstTxt(); pintarDab();
}
/* ---- Registro de atenciones: cada «Calcular» queda guardado TAL CUAL (proy_config/dabs_<SUC>_<id>_<parte>);
   la lista está en proy_config/dabh_<SUC>; al CERRAR (🔒) sus cantidades pasan a proy_config/dabd_<SUC>_<id> y ya no se pueden cambiar. */
const dabK = f => norm(f).replace(/[^A-Z0-9]+/g, "_");
const dabQuien = () => S.perfil?.nombre || S.perfil?.usuario || "";
const dabFh = t => t ? new Date(t).toLocaleString("es-PE", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "";
async function dabLista(f) { const d = await getDoc(doc(db, "proy_config", "dabh_" + dabK(f))); let l = []; try { l = JSON.parse(d.data()?.lista || "[]"); } catch {} return l; }
const dabListaGuardar = (f, l) => setDoc(doc(db, "proy_config", "dabh_" + dabK(f)), { tipo: "dabh", suc: f, lista: JSON.stringify(l), actualizado: new Date().toISOString() });
async function dabGuardarSnap(R) {
  const K = dabK(R.f), id = Date.now().toString(36), js = R.filas.map(y => JSON.stringify(y)), partes = []; let cur = [], len = 0;
  for (const t of js) { if (len + t.length > 400000 && cur.length) { partes.push(cur); cur = []; len = 0; } cur.push(t); len += t.length + 1; } if (cur.length || !partes.length) partes.push(cur);
  await Promise.all(partes.map((p, i) => setDoc(doc(db, "proy_config", `dabs_${K}_${id}_${i}`), { tipo: "dabs", suc: R.f, id, i, datos: "[" + p.join(",") + "]" })));
  let l = await dabLista(R.f); const viejas = l.filter(e => !e.cerrada);   // la abierta anterior se reemplaza por este cálculo (los cambios de usted se mantienen)
  const e = { id, fecha: new Date().toISOString(), por: dabQuien(), N: R.N, D: R.D, hasta: R.hasta, desde: R.desde, cubre: R.cubre, partes: partes.length, n: R.filas.length, cerrada: false };
  l = [...l.filter(x => x.cerrada), e]; await dabListaGuardar(R.f, l);
  for (const v of viejas) for (let i = 0; i < (v.partes || 1); i++) deleteDoc(doc(db, "proy_config", `dabs_${K}_${v.id}_${i}`)).catch(() => {});
  S.dab.lista = l; S.dab.res = { ...R, ...e, f: R.f }; dabHistPintar();
}
async function dabCargar(f, e) {
  const K = dabK(f), ds = await Promise.all(Array.from({ length: e.partes || 1 }, (_, i) => getDoc(doc(db, "proy_config", `dabs_${K}_${e.id}_${i}`))));
  const filas = ds.flatMap(d => { try { return JSON.parse(d.data()?.datos || "[]"); } catch { return []; } });
  if (e.cerrada) { S.dab.un?.(); S.dab.un = null; S.dab.suc = ""; const d = await getDoc(doc(db, "proy_config", `dabd_${K}_${e.id}`)); let l = []; try { l = JSON.parse(d.data()?.datos || "[]"); } catch {} S.dab.dec = new Map(l); S.dab.decT = d.data()?.actualizado || ""; S.dab.tope = +d.data()?.tope || 0; $("dabTope").value = S.dab.tope || ""; }
  S.dab.res = { ...e, f, filas }; if (!e.cerrada) dabEscuchar(f); dabEstTxt(); dabHistPintar(); pintarDab();
}
function dabEstTxt() { const R = S.dab.res; if (!R) return; const d = t => (t || "").split("-").reverse().join("/");
  $("dabEst").innerHTML = (R.cerrada ? `<b class="rojo-t">🔒 Atención CERRADA el ${esc(dabFh(R.cerradaFecha))}${R.cerradaPor ? " por " + esc(R.cerradaPor) : ""}: solo lectura, no se puede cambiar.</b> `
    : `<b>📝 Atención abierta</b> · calculada el ${esc(dabFh(R.fecha))}${R.por ? " por " + esc(R.por) : ""} (guardada tal cual; sus cambios se guardan solos) · `) +
    esc(`ventas hasta ${d(R.hasta)} · reporte del ${d(R.desde)} al ${d(R.hasta)} (${R.N} días)${R.cubre === false ? " ⚠️ el kardex guardado no tenía tantos días" : ""} · atender para ${R.D} días`);
  $("dabCerrar").hidden = !!R.cerrada; $("dabReabrir").hidden = !dabPuedeReabrir(R); }
// REABRIR una atención cerrada: solo si se cerró HOY, es la última y no hay otra abierta; pide la clave ABRIR
const dabPuedeReabrir = R => { if (!R?.cerrada || !R.cerradaFecha || fLoc(new Date(R.cerradaFecha)).slice(0, 10) !== fLoc(new Date()).slice(0, 10)) return false;
  const l = S.dab.lista || []; return !l.some(e => !e.cerrada) && l.filter(e => e.cerrada).sort((a, b) => String(a.fecha).localeCompare(String(b.fecha))).pop()?.id === R.id; };
async function dabReabrir() { const R = S.dab.res; if (!dabPuedeReabrir(R)) return toast("Solo se puede reabrir la última atención y el mismo día en que se cerró.");
  const k = prompt(`Para REABRIR la atención de ${corto(R.f)} cerrada hoy, escriba la clave:`); if (k == null) return;
  if (k.trim().toUpperCase() !== "ABRIR") return alert("Clave incorrecta: no se reabrió.");
  const K = dabK(R.f);
  try { const l = await dabLista(R.f), e = l.find(x => x.id === R.id); if (!e) throw new Error("no se encontró la atención en el registro");
    if (l.some(x => !x.cerrada)) throw new Error("ya hay otra atención abierta en esta sucursal");
    const d = await getDoc(doc(db, "proy_config", `dabd_${K}_${R.id}`));
    await setDoc(doc(db, "proy_config", dabId(R.f)), { tipo: "dab", suc: R.f, snap: R.id, tope: +d.data()?.tope || 0, datos: d.data()?.datos || "[]", actualizado: new Date().toISOString() });
    Object.assign(e, { cerrada: false, reabierta: new Date().toISOString(), reabiertaPor: dabQuien() }); delete e.cerradaFecha; delete e.cerradaPor;
    await dabListaGuardar(R.f, l); S.dab.lista = l; await dabCargar(R.f, e); toast("🔓 Atención reabierta: ya puede hacer cambios y volver a cerrarla.");
  } catch (x) { avisar(x); } }
function dabHistPintar() { const l = [...(S.dab.lista || [])].reverse(), R = S.dab.res;
  $("dabHist").innerHTML = l.length ? (R?.id && l.some(e => e.id === R.id) ? "" : `<option value="" selected>Elija una para verla… (${l.length})</option>`) + l.map(e => `<option value="${esc(e.id)}"${R?.id === e.id ? " selected" : ""}>${e.cerrada ? "🔒" : "📝"} ${esc(dabFh(e.fecha))} · ${e.cerrada ? `cerrada · ${nf(e.prods || 0)} prod. · ${nf(e.uds || 0)} u.` : "abierta"}${e.por ? " · " + esc(e.por) : ""}</option>`).join("") : '<option value="">(todavía no hay)</option>'; }
async function dabAbrirSuc(f) { if (f === "*") { S.dab.res = null; $("dabMarca").textContent = ""; $("dabEst").textContent = ""; return pintarDab(); } S.dab.res = null; S.dab.lista = []; $("dabMarca").textContent = ""; $("dabEst").textContent = ""; $("dabCerrar").hidden = true; dabHistPintar(); pintarDab(); if (!f) return;
  $("dabEst").textContent = "Buscando las atenciones guardadas…"; try { S.dab.lista = await dabLista(f); } catch (e) { avisar(e); }
  if ($("dabSuc").value !== f) return; dabHistPintar(); const ab = S.dab.lista.find(e => !e.cerrada);
  if (ab) return dabCargar(f, ab).catch(avisar);
  $("dabEst").textContent = S.dab.lista.length ? "No hay atención abierta: presione «Calcular» para empezar una nueva (las anteriores están en «Atenciones guardadas»)." : "Presione «Calcular»: lo que salga quedará guardado tal cual."; }
async function dabCerrar() { const R = S.dab.res; if (!R || R.cerrada) return; const van = R.filas.filter(y => dabFin(y) > 0), uds = van.reduce((a, y) => a + dabFin(y), 0);
  if (!confirm(`¿CERRAR con candado 🔒 la atención de ${corto(R.f)}?\n\nSe envían ${nf(van.length)} productos (${nf(uds)} unidades).\nDespués ya no se podrá cambiar nada; queda guardada en «Atenciones guardadas».`)) return;
  const K = dabK(R.f), ahora = new Date().toISOString();
  try { clearTimeout(S.dab.tm);
    await setDoc(doc(db, "proy_config", `dabd_${K}_${R.id}`), { tipo: "dabd", suc: R.f, id: R.id, tope: dabTopeD(), datos: JSON.stringify([...S.dab.dec]), actualizado: ahora });
    const l = await dabLista(R.f), e = l.find(x => x.id === R.id); if (!e) throw new Error("no se encontró la atención en el registro");
    Object.assign(e, { cerrada: true, cerradaFecha: ahora, cerradaPor: dabQuien(), prods: van.length, uds }); await dabListaGuardar(R.f, l);
    S.dab.un?.(); S.dab.un = null; S.dab.suc = ""; await setDoc(doc(db, "proy_config", dabId(R.f)), { tipo: "dab", suc: R.f, snap: "", datos: "[]", actualizado: ahora });
    S.dab.lista = l; Object.assign(R, { cerrada: true, cerradaFecha: ahora, cerradaPor: e.cerradaPor, prods: van.length, uds }); dabEstTxt(); dabHistPintar(); pintarDab(); toast("🔒 Atención cerrada y guardada.");
  } catch (x) { avisar(x); } }
/* días que le dura: su stock (y su stock + lo que se va a atender) entre lo que vende por día (el pronóstico; si no hay, lo vendido en los días del reporte) */
const dabRitmo = y => { const R = S.dab.res; return y.fc > 0 ? y.fc : y.ven > 0 && R?.N ? y.ven / R.N : 0; };
const dabDura = (y, mas) => { const r = dabRitmo(y); return r > 0 ? Math.round(((+y.st || 0) + mas) / r) : null; };
const dabDuraTxt = y => { const a = dabDura(y, 0), q = dabFin(y), b = q > 0 ? dabDura(y, q) : null, c = v => v == null ? "" : v < 7 ? "rojo-t" : v > 120 ? "amb-t" : "";
  if (a == null) return `<span class="muted" title="Sin venta para calcular">sin venta</span>`;
  return `<b class="${c(a)}">${nf(a)} d</b>${b != null ? ` <span class="${c(b)}" title="Con lo que se va a atender (${nf(q)}) más su stock">(${nf(b)} d)</span>` : ""}`; };
/* ÚLTIMO ENVÍO de droguería a la sucursal (del kardex): fecha y cantidad de ese día */
const dabUltEnv = (f, c) => { const l = S.sg?.env?.get(f + "|" + c) || []; if (!l.length) return S.sg?.env ? null : undefined; const fe = l.reduce((a, e) => String(e.fecha).slice(0, 10) > a ? String(e.fecha).slice(0, 10) : a, "");
  return { f: fe, q: Math.round(l.filter(e => String(e.fecha).slice(0, 10) === fe).reduce((a, e) => a + (+e.q || 0), 0) * 100) / 100 }; };
const dabUeTxt = y => { const u = y.ue !== undefined ? y.ue : dabUltEnv(S.dab.res?.f, y.c); if (u === undefined) return '<span class="muted" title="Leyendo los envíos del kardex…">leyendo kardex…</span>'; if (!u) return '<span class="muted" title="Sin envíos en los últimos 4 meses">sin envíos recientes</span>';
  const d = Math.round((new Date(fLoc(new Date()).slice(0, 10) + "T12:00:00") - new Date(u.f + "T12:00:00")) / 864e5);
  return `<b>${u.f.split("-").reverse().join("/")}</b><br><small class="${d > 60 ? "rojo-t" : "muted"}">${nf(u.q)} u · hace ${nf(d)} d</small>`; };
const dabVtTxt = r => { if (!r) return '<span class="muted">…</span>'; if (r.sin) return '<span class="muted">–</span>'; const n = v => v == null ? "–" : nf(Math.round(v * 10) / 10);
  return `<span class="rp-vm">${(r.meses || []).map(([m, v]) => `${MES_C[+m.slice(5) - 1]} <b>${n(v)}</b>`).join(" · ")}</span>` + (r.conDias ? `<span class="rp-vs">${MES_C[+r.act.slice(5) - 1]}: ${(r.sem || []).map((v, i) => `S${i + 1} <b>${n(v)}</b>`).join(" · ") || "–"}</span>` : ""); };
// cada cálculo es un pedido distinto: solo valen los cambios hechos DESPUÉS de ese cálculo (los de cálculos anteriores no se arrastran)
const dabDec = c => { const d = S.dab.dec.get(c); return d && (!S.dab.res?.fecha || (d.fecha || "") >= S.dab.res.fecha) ? d : null; };
/* Lo que se atiende: lo recomendado, salvo que usted lo haya cambiado (o puesto ✕). */
/* NO ATENDER si ya le alcanza más de N días (con su stock, a su ritmo de venta). Las urgencias y asignaciones pendientes van igual */
const dabTopeD = () => +S.dab.tope || 0;
const dabCorta = y => { const t = dabTopeD(); if (!t || !(y.sug > 0) || (y.u && y.u.est !== "ok") || /asignaci|Cantidad fija/.test(y.de || "")) return false; const a = dabDura(y, 0); return a != null && a > t; };
const dabSug = y => dabCorta(y) ? 0 : y.sug || 0;
const dabCam = y => { const d = dabDec(y.c); return d && d.de !== "ok" && (d.de === "no" || +d.q !== dabSug(y)) ? d : null; };
const dabFin = y => { const d = dabCam(y); return d ? +d.q || 0 : dabSug(y) || 0; };
// COMENTARIO DE LA SUCURSAL (respuesta en su kardex / módulo o nota) de los últimos 30 días, que no diga «no se requiere / no se mueve»:
// el producto entra en «los que se atienden» aunque vaya 0, para que usted decida cuánto enviar
const dabComSuc = y => { const lim = new Date(Date.now() - 30 * 864e5).toISOString(); return !!y.nt?.some(n => (n.k === "resp" && !/^no_/.test(n.es || "") || n.k === "nota") && (!n.fe || n.fe >= lim)); };
const dabVa = y => dabFin(y) > 0 || dabComSuc(y);
/* filtro por LÍNEA y FAMILIA (la misma clasificación del Kardex / Reposición por reportes) */
const dabPasaClas = y => { const li = $("dabLin").value, fa = $("dabFam").value; if (!li && !fa) return true; const k = rpClasDe(y.n); return (!li || k.t === li) && (!fa || k.f === fa); };
function dabOpcClas() { const R = S.dab.res; if (!R) return; for (const [k, id] of [["t", "dabLin"], ["f", "dabFam"]]) { const act = $(id).value, v = [...new Set(R.filas.map(y => rpClasDe(y.n)[k]).filter(Boolean))].sort((a, b) => a.localeCompare(b, "es"));
  $(id).innerHTML = `<option value="">Todas</option>` + v.map(o => `<option ${o === act ? "selected" : ""}>${esc(o)}</option>`).join(""); } }
function dabVis() { const R = S.dab.res; if (!R) return []; const v = $("dabVer").value, q = norm($("dabQ").value).trim();
  const lf = $("dabLabF").value;
  return R.filas.filter(y => (!q || norm(`${y.c} ${y.n} ${y.l}`).includes(q)) && dabPasaClas(y) && (!lf || (lf === "sin" ? !y.lp : y.lp?.m === lf || (lf === "COM" && y.lp?.t?.includes("COM")))) && (v === "" ? true : v === "pend" ? !dabCam(y) && dabFin(y) > 0 : v === "van" ? dabVa(y) : v === "dec" ? !!dabCam(y) : v === "urg" ? !!y.u : v === "nota" ? y.nt?.some(n => n.k !== "lot") : v === "qb" ? !!y.qb :
    v === "rec" ? y.rec > 0 : v === "cero" ? !(y.rec > 0) : v === "dif" ? new Set([y.qP, y.qR, y.qM].filter(n => n > 0)).size > 1 || (y.qP > 0) !== (y.qR > 0 || y.qM > 0) : v === "falta" ? y.puede < y.rec : true))
    .sort((a, b) => (!!b.u - !!a.u) || (b.rec > 0) - (a.rec > 0) || a.l.localeCompare(b.l, "es") || a.n.localeCompare(b.n, "es")); }
function pintarDab() {
  if (S.vista !== "vDab") return; escucharLabPol(); escucharCanje(); labPintar(); if (!S.sg.env && !S.sg.cargando) sgCargarEnvios().catch(() => {}); rpPrepararVentas(); cargarCatalogo(); cargarPedidos(); escucharRpNotas(); escucharAsig(); if (!S.auxMap) cargarAux();
  if (!$("dabSuc").options.length) $("dabSuc").innerHTML = '<option value="">Elija la sucursal…</option><option value="*">🏬 Todas las sucursales (por línea / familia)</option>' + FARMACIAS.filter(f => /^ALMACEN /.test(f)).map(f => `<option value="${esc(f)}">${esc(corto(f))}</option>`).join("");
  $("dabDiasB").querySelectorAll("[data-dabd]").forEach(b => b.classList.toggle("act", b.dataset.dabd === $("dabDias").value));
  $("dabNB").querySelectorAll("[data-dabn]").forEach(b => b.classList.toggle("act", b.dataset.dabn === $("dabN").value));
  const todas = $("dabSuc").value === "*"; $("vDab").classList.toggle("dab-todas", todas); $("dabTodas").hidden = !todas; if (todas) return dabTPintar(); $("dabTabla").className = "tabla";
  const R = S.dab.res; if (!R) { $("dabRes").innerHTML = ""; $("dabTabla").innerHTML = '<tbody><tr class="vacia"><td>Elija la sucursal y presione «Calcular». Todo sale solo: ventas del kardex, lo que pide el módulo de la sucursal, el planificador, urgencias y notas.</td></tr></tbody>'; return; }
  if (escribiendo("dabTabla", pintarDab)) return; dabExtras();
  const all = R.filas, cam = all.filter(y => dabCam(y)), van = all.filter(y => dabVa(y)), uT = van.reduce((a, y) => a + dabFin(y), 0), cos = van.reduce((a, y) => a + dabFin(y) * (+(S.karProd?.[y.c]?.[2]) || 0), 0);
  const vv = $("dabVer").value;
  $("dabRes").innerHTML = [[nf(all.length), "productos en la lista", "", ""], [nf(van.length), "productos que se atienden", "verde", "van"], [nf(cam.length), "cambiados por usted", cam.length ? "amb" : "", "dec"],
    [nf(uT), `unidades a enviar · S/ ${nf(Math.round(cos))}`, "verde", "van"], [nf(all.filter(y => y.u).length), "con urgencia (van sí o sí)", "rojo", "urg"],
    [nf(all.filter(y => y.nt?.some(n => n.k !== "lot")).length), "con notas o comentarios", "azul", "nota"], [nf(all.filter(y => y.puede < y.rec).length), "droguería no alcanza", "rojo", "falta"],
    ...(all.some(y => y.qb) ? [[nf(all.filter(y => y.qb).length), "sin stock o se acaba en ≤ 7 días (falló el pronóstico)", "rojo", "qb"]] : [])]
    .map(([b, t, k, v], i) => `<button type="button" class="card ent-card${vv === v && (i !== 3) ? " act" : ""}" data-dabv="${v}" title="Ver solo estos en la lista"><b>${b}</b><small>${k ? `<span class="chip ${k}">${esc(t)}</span>` : esc(t)}</small></button>`).join("");
  if (!S.rpClas && !S.dab.clasP) S.dab.clasP = window.cargarClasificacion?.().then(c => { S.rpClas = c; if (S.vista === "vDab") pintarDab(); }).catch(() => {});
  dabOpcClas();
  $("dabTopeB").querySelectorAll("[data-dabt]").forEach(b => b.classList.toggle("act", +b.dataset.dabt === dabTopeD()));
  $("dabModo").querySelectorAll("[data-dabm]").forEach(b => b.classList.toggle("act", b.dataset.dabm === S.dab.modo));
  if (S.dab.modo === "env") return dabPintarEnv();
  const l = dabVis(), n1 = v => nf(Math.round(v * 10) / 10);
  $("dabMarca").textContent ||= S.dab.decT ? "decisiones del " + new Date(S.dab.decT).toLocaleString("es-PE", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "";
  $("dabTabla").innerHTML = `<thead><tr><th>Producto</th><th>Se atiende<br><small>(cambie solo si quiere)</small></th><th class="der">Stock suc.</th><th class="der">Le alcanza<br><small>(con lo que va)</small></th><th>Último envío<br><small>a la sucursal</small></th><th>Ventas (3 meses · este mes por semanas)</th><th class="der">Drog.</th><th>Notas y comentarios</th><th class="der">Reporte<br><small>venta ${R.N} d → ${R.D} d − stock</small></th><th class="der">Módulo<br><small>suc.</small></th><th class="der">Planif.<br><small>${R.D} d</small></th><th class="der">Recomienda</th><th>Por qué</th></tr></thead><tbody>` +
    (l.length ? l.slice(0, 1500).map(y => { const d = dabCam(y), pq = [...(dabCorta(y) ? [`⏸️ ya le alcanza ${dabDura(y, 0)} días (más de ${dabTopeD()}): no se atiende (recomendaba ${y.sug})`] : []), ...(y.pq || [])], lk = R.cerrada;
      return `<tr class="${d ? "dab-cam" : y.u ? "dab-u" : y.forz ? "rf-forz" : y.nt?.some(n => n.k !== "lot") ? "dab-n" : ""}"><td class="p"><a href="#" data-fichap="${esc(y.c)}" data-fichaf="${esc(R.f)}"><b>${esc(y.n)}</b></a><br><small class="muted">${esc(y.c)} · ${esc(y.l)}</small>${auxDe(y.c, y.l) ? ` <span class="chip azul">Aux. ${auxDe(y.c, y.l)}</span>` : ""}<div class="lp-fila">${labChip(y.lp, true)}${canjeChip(y.c)}</div>${(u => u ? `<div class="dab-uc" title="Última compra que ingresó a droguería (kardex)">📥 Último ingreso: <b>${u.f.split("-").reverse().join("/")}</b>${u.q ? ` · ${nf(Math.round(u.q * 10) / 10)} u` : ""}${u.prov ? ` · ${esc(u.prov)}` : ""}</div>` : "")(sgUltComp(y.c))}</td>
      <td class="dab-dec">${d ? `<b class="dab-q">${nf(d.q)}</b> <small class="muted">${d.de === "no" ? "no se envía" : "cambiado"} (recomendaba ${nf(dabSug(y))})${d.por ? " · " + esc(d.por) : ""}</small>${lk ? "" : ` <button type="button" class="ab-x rp-desh" data-dabx="${esc(y.c)}" title="Volver a lo recomendado">↺</button>`}`
        : `<b class="dab-q ${dabSug(y) > 0 ? "" : "muted"}">${nf(dabSug(y))}</b> <small class="muted">${dabSug(y) > 0 ? "va así" : "no va"}</small>${!dabCam(y) && !(dabSug(y) > 0) && dabComSuc(y) ? '<br><small class="dab-cs">💬 la sucursal comentó: decida cuánto enviar</small>' : ""}${lk ? "" : `<details class="dab-cb" open><summary>cambiar</summary><div class="rp-eleg">${dabSug(y) > 0 ? `<button type="button" class="rp-b del-b" data-dab="${esc(y.c)}" data-q="0" data-de="no" title="No se envía">✕ no enviar</button>` : ""}${dabTeclado(y.c)}</div></details>`}`}</td>
      <td class="der rp-stk ${y.st < 1 ? "rojo-t" : ""}"><b>${n1(y.st)}</b></td><td class="der dab-dura">${dabDuraTxt(y)}</td><td class="dab-ue">${dabUeTxt(y)}</td>
      <td class="sg-vta">${dabVtTxt(y.vt)}</td>
      <td class="der">${y.drog >= 1 ? `<b>${n1(y.drog)}</b>` : `<span class="rojo-t">${n1(y.drog)}</span>`}</td>
      <td class="rp-notas">${(y.nt || []).map(n => `<div class="rp-nota ${n.k}">${esc(n.t)}${n.q ? ` <small>${esc(n.q)}</small>` : ""}</div>`).join("")}</td>
      <td class="der">${y.qR ? nf(y.qR) : '<span class="muted">0</span>'}${y.ven ? `<br><small class="muted">vendió ${n1(y.ven)}</small>` : ""}</td>
      <td class="der">${y.qM ? nf(y.qM) : '<span class="muted">0</span>'}</td>
      <td class="der">${y.qP ? nf(y.qP) : '<span class="muted">0</span>'}</td>
      <td class="der dab-rec"><b>${nf(y.rec)}</b><br><small class="muted">${esc(y.de)}</small>${y.puede < y.rec ? `<br><small class="rojo-t">alcanza ${nf(y.puede)}</small>` : ""}${!y.alc && y.rep?.length ? `<div class="dab-otras">${y.rep.map(z => `<span class="pl-r ${z.env >= z.nec ? "ok" : z.env > 0 ? "par" : "no"}">${esc(corto(z.f))} ${nf(z.env)}/${nf(z.nec)} <small>(${n1(z.stk)})</small></span>`).join("")}</div>` : ""}</td>
      <td class="pl-pq">${pq.map(t => `<div>${esc(t)}</div>`).join("")}</td></tr>`; }).join("")
      : `<tr class="vacia"><td colspan="13">Nada con estos filtros.</td></tr>`) + "</tbody>";
}
/* Lista final «A enviar»: lo que de verdad sale (recomendado + sus cambios), al día. */
const dabEnvio = () => { const R = S.dab.res; if (!R) return []; const q = norm($("dabQ").value).trim();
  return R.filas.filter(y => dabFin(y) > 0 && dabPasaClas(y) && (!q || norm(`${y.c} ${y.n} ${y.l}`).includes(q))).map(y => ({ y, a: auxDe(y.c, y.l) || 0 }))
    .sort((p, r) => (p.a || 99) - (r.a || 99) || p.y.l.localeCompare(r.y.l, "es") || p.y.n.localeCompare(r.y.n, "es")); };
function dabPintarEnv() { const R = S.dab.res, l = dabEnvio(), tot = l.reduce((a, { y }) => a + dabFin(y), 0);
  $("dabTabla").innerHTML = `<thead><tr><th>Código</th><th>Producto</th><th>Laboratorio</th><th>Auxiliar</th><th class="der">Cantidad</th><th>Cambiar</th></tr></thead><tbody>` +
    (l.length ? l.map(({ y, a }) => { const d = dabCam(y); return `<tr class="${d ? "dab-cam" : ""}"><td>${esc(y.c)}</td><td><a href="#" data-fichap="${esc(y.c)}" data-fichaf="${esc(R.f)}"><b>${esc(y.n)}</b></a>${y.u ? ' <span class="chip rojo">urgencia</span>' : ""}</td><td>${esc(labAbr(y.l))}</td><td>${esc(auxTxt(a))}</td>
      <td class="der"><b class="dab-q">${nf(dabFin(y))}</b>${d ? `<br><small class="muted">recomendaba ${nf(dabSug(y))}</small>` : ""}</td>
      <td>${R.cerrada ? "🔒" : `${d ? `<button type="button" class="ab-x rp-desh" data-dabx="${esc(y.c)}" title="Volver a lo recomendado">↺</button>` : ""}<details class="dab-cb" open><summary>cambiar</summary><div class="rp-eleg"><button type="button" class="rp-b del-b" data-dab="${esc(y.c)}" data-q="0" data-de="no" title="No se envía">✕ no enviar</button>${dabTeclado(y.c)}</div></details>`}</td></tr>`; }).join("")
      + `<tr class="dab-tot"><td colspan="4"><b>Total: ${nf(l.length)} productos</b></td><td class="der"><b>${nf(tot)}</b></td><td></td></tr>`
      : `<tr class="vacia"><td colspan="6">Todavía no hay nada para enviar.</td></tr>`) + "</tbody>"; }
$("dabModo").addEventListener("click", e => { const b = e.target.closest("[data-dabm]"); if (!b) return; S.dab.modo = b.dataset.dabm; pintarDab(); });
// productos o insumos AGREGADOS A MANO (no salieron en la lista): se guardan como una decisión más { add: 1, n, l, q } y se muestran como fila
function dabExtras() { const R = S.dab.res; if (!R) return; const f = R.f;
  for (const [c, d] of S.dab.dec) { if (!d?.add || !dabDec(c) || R.filas.some(y => y.c === c)) continue; const lp = labPolDe(c);
    R.filas.push({ add: 1, lp: lp ? { m: lp.siempre?.includes(f) ? "historico" : lp.modo, t: lp.tags || [], com: lp.com || "" } : null, c, n: d.n || prodCat(c)?.n || c, l: d.l || prodCat(c)?.ln || "",
      st: Math.round((+(S.karStock?.[c]?.[f]?.[0]) || 0) * 10) / 10, drog: Math.round((rpDrog(c) ?? 0) * 10) / 10, qP: 0, qR: 0, qM: 0, ven: 0, rec: 0, sug: 0, puede: 0, de: "Agregado a mano", u: null, nota: "", forz: false,
      vt: (() => { try { return $("fichaFrame").contentWindow.ventasRes(c, f) || null; } catch { return null; } })(), nt: rpNotas(f, c).map(n => ({ k: n.k, t: n.t, q: n.q || "" })),
      pq: [`➕ agregado a mano por ${d.por || "–"} (no salió en la lista)`], ue: dabUltEnv(f, c), fc: null }); } }
$("dabAdd").addEventListener("input", () => { const q = norm($("dabAdd").value).trim(); if (q.length < 2) return;
  $("dabAddL").innerHTML = (S.catalogo || []).filter(p => p.k.includes(q)).slice(0, 40).map(p => `<option value="${esc(p.c)} · ${esc(p.n)}">${esc(p.ln || "")}</option>`).join(""); });
const dabAgregar = () => { const R = S.dab.res; if (!R) return toast("Primero calcule o abra una atención."); if (R.cerrada) return toast("🔒 Esta atención está cerrada: no se puede cambiar.");
  const t = $("dabAdd").value.trim(), c = t.split(" · ")[0].trim(), p = prodCat(c); if (!p) return toast("Elija el producto de la lista (código o nombre).");
  const ya = R.filas.find(y => y.c === p.c); const q = Math.max(1, Math.round(+$("dabAddQ").value || 1));
  if (ya && !ya.add) { dabPoner(p.c, q, q === dabSug(ya) ? "ok" : "cam"); toast(`${p.n} ya estaba en la lista: se puso ${q}.`); }
  else { S.dab.dec.set(p.c, { add: 1, n: p.n, l: p.ln || "", q, de: "cam", por: dabQuien(), fecha: new Date().toISOString() }); dabGuardar(); pintarDab(); toast(`➕ ${p.n}: ${q} agregado.`); }
  $("dabAdd").value = ""; $("dabAddQ").value = ""; $("dabAdd").focus(); };
$("dabAddB").addEventListener("click", dabAgregar);
$("dabAdd").addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); $("dabAddQ").focus(); } });
$("dabAddQ").addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); dabAgregar(); } });
const dabTeclado = c => `<span class="rp-kp" data-dkpc="${esc(c)}"><span class="rp-kpv" title="Clic para borrar">${esc(S.dab.kp.get(c) || "")}</span>${[1, 2, 3, 4, 5, 6, 7, 8, 9, 0].map(d => `<button type="button" data-dkp="${d}">${d}</button>`).join("")}<button type="button" class="rp-kpok" data-dkpok title="Guardar esta cantidad">↵</button></span>`;
const dabPoner = (c, q, de) => { if (S.dab.res?.cerrada) return toast("🔒 Esta atención está cerrada: no se puede cambiar."); const pv = S.dab.dec.get(c); S.dab.dec.set(c, { ...(pv?.add ? { add: 1, n: pv.n, l: pv.l } : {}), q: Math.max(0, Math.round(q)), de, por: S.perfil?.nombre || S.perfil?.usuario || "", fecha: new Date().toISOString() }); S.dab.kp.delete(c); dabGuardar(); pintarDab(); };
$("dabTabla").addEventListener("click", e => {
  const b = e.target.closest("[data-dab]"); if (b) return dabPoner(b.dataset.dab, +b.dataset.q, b.dataset.de);
  const x = e.target.closest("[data-dabx]"); if (x) { if (S.dab.res?.cerrada) return; S.dab.dec.delete(x.dataset.dabx); const ix = S.dab.res.filas.findIndex(y => y.c === x.dataset.dabx && y.add); if (ix >= 0) S.dab.res.filas.splice(ix, 1); dabGuardar(); return pintarDab(); }
  const k = e.target.closest("[data-dkp]"), kc = e.target.closest("[data-dkpc]")?.dataset.dkpc;
  if (k && kc) { const v = ((S.dab.kp.get(kc) || "") + k.dataset.dkp).replace(/^0+(?=\d)/, "").slice(0, 5); S.dab.kp.set(kc, v); e.target.closest("[data-dkpc]").querySelector(".rp-kpv").textContent = v; return; }
  if (e.target.closest(".rp-kpv") && kc) { S.dab.kp.delete(kc); e.target.textContent = ""; return; }
  if (e.target.closest("[data-dkpok]") && kc && !kc.includes("|")) { const v = S.dab.kp.get(kc); if (v == null || v === "") return toast("Marque la cantidad con los números."); const y = S.dab.res?.filas.find(z => z.c === kc); dabPoner(kc, +v, +v === (y ? dabSug(y) : null) ? "ok" : "cam"); }
});
$("dabOk").addEventListener("click", () => dabCalcular());
/* ===================== DANIEL · TODAS LAS SUCURSALES (por línea / familia) =====================
   Calcula cada sucursal como Daniel (mismas reglas) pero SOLO los productos de la línea o familia elegida, y reparte lo que hay
   en droguería entre todas (primero la que se quedaría sin stock antes). Queda guardado el último cuadro:
   proy_config/dabT (datos del cuadro, en partes dabT_0, dabT_1…) y proy_config/dabTd (lo que se cambió a mano: «suc|cod» → cantidad). */
S.dabT = null; S.dabTd = new Map();
// QUITAR del cálculo algunas LÍNEAS (p. ej. PAÑALES) o algunas SUCURSALES: se recuerda en este navegador
const dabTEx = () => { try { return JSON.parse(localStorage.getItem("dabTEx") || "{}"); } catch { return {}; } };
function dabTExPintar(id, ops) { const ex = new Set(dabTEx()[id] || []), d = $(id); if (!d) return;
  d.querySelector(".dab-ex-pop").innerHTML = `<div class="dab-ex-b"><button type="button" class="btn" data-dex="0">Quitar ninguna</button></div>` + ops.map(([v, t]) => `<label><input type="checkbox" value="${esc(v)}" ${ex.has(v) ? "checked" : ""}> ${esc(t)}</label>`).join("");
  dabTExRes(id); }
function dabTExRes(id) { const d = $(id), l = [...d.querySelectorAll(".dab-ex-pop input:checked")].map(i => i.parentElement.textContent.trim());
  d.querySelector("summary").textContent = l.length ? `sin ${l.length}: ${l.join(", ")}` : "ninguna"; }
const dabTExVal = id => [...($(id)?.querySelectorAll(".dab-ex-pop input:checked") || [])].map(i => i.value);
for (const id of ["dabTExL", "dabTExS"]) $(id)?.addEventListener("change", () => { const e = dabTEx(); e[id] = dabTExVal(id); localStorage.setItem("dabTEx", JSON.stringify(e)); dabTExRes(id); });
for (const id of ["dabTExL", "dabTExS"]) $(id)?.addEventListener("click", ev => { if (ev.target.closest("[data-dex]")) { $(id).querySelectorAll(".dab-ex-pop input").forEach(i => i.checked = false); const e = dabTEx(); e[id] = []; localStorage.setItem("dabTEx", JSON.stringify(e)); dabTExRes(id); } });
document.addEventListener("click", ev => { for (const id of ["dabTExL", "dabTExS"]) { const d = $(id); if (d?.open && !d.contains(ev.target)) d.open = false; } });
function dabTOpc() { if (S.dabTOp || !S.rpClas || !S.catalogo?.length) return; const t = new Set(), fa = new Set();
  for (const p of S.catalogo) { const k = rpClasDe(p.n); if (k.t) t.add(k.t); if (k.f) fa.add(k.f); }
  S.dabTOp = 1; const op = s => [...s].sort((x, y) => x.localeCompare(y, "es")).map(v => `<option value="${esc(v)}">${esc(v)}</option>`).join("");
  $("dabTLin").innerHTML = '<option value="">Todas</option>' + op(t); $("dabTFam").innerHTML = '<option value="">Todas</option>' + op(fa);
  dabTExPintar("dabTExL", [...t].sort((x, y) => x.localeCompare(y, "es")).map(v => [v, v]));
  dabTExPintar("dabTExS", FARMACIAS.filter(f => /^ALMACEN /.test(f)).map(f => [f, corto(f)]));
  if (S.dabT) { $("dabTLin").value = S.dabT.lin || ""; $("dabTFam").value = S.dabT.fam || ""; $("dabTModo").value = S.dabT.modo || "lin"; } }
// CUADROS GUARDADOS: cada cálculo es un cuadro nuevo (no reemplaza a los anteriores). Lista en proy_config/dabTh;
// cada cuadro: proy_config/dabT_<id> (datos) + dabT_<id>_<parte> + dabTd_<id> (lo cambiado a mano). El primero que hubo («v1») usa dabT / dabT_<parte> / dabTd.
const dabTDocs = id => id === "v1" ? { m: "dabT", p: i => "dabT_" + i, d: "dabTd" } : { m: "dabT_" + id, p: i => "dabT_" + id + "_" + i, d: "dabTd_" + id };
S.dabTL = [];
async function dabTAbrir(id) { const D = dabTDocs(id), m = await getDoc(doc(db, "proy_config", D.m)); if (!m.exists()) return toast("No se encontró ese cuadro.");
  const x = m.data(); let t = ""; for (let i = 0; i < (x.partes || 0); i++) t += (await getDoc(doc(db, "proy_config", D.p(i)))).data()?.d || "";
  S.dabT = { ...x, id, filas: JSON.parse(t || "[]") }; S.dabTd = new Map();
  const d = await getDoc(doc(db, "proy_config", D.d)); if (d.exists() && d.data().snap === x.fecha) S.dabTd = new Map(JSON.parse(d.data().datos || "[]"));
  $("dabTHist").value = id; if (S.dabTOp) { $("dabTLin").value = x.lin || ""; $("dabTFam").value = x.fam || ""; $("dabTModo").value = x.modo || "lin"; } pintarDab(); }
function dabTHistPintar() { const l = [...S.dabTL].reverse();
  $("dabTHist").innerHTML = l.length ? l.map(e => `<option value="${esc(e.id)}">${esc(e.nom)} · ${esc(dabFh(e.fecha))}${e.por ? " · " + esc(e.por) : ""}${e.uds != null ? ` · ${nf(e.uds)} u` : ""}</option>`).join("") : '<option value="">(todavía ninguno)</option>';
  if (S.dabT?.id) $("dabTHist").value = S.dabT.id; }
async function dabTCargar() { if (S.dabTCargado) return; S.dabTCargado = true;
  try { const h = await getDoc(doc(db, "proy_config", "dabTh")); try { S.dabTL = JSON.parse(h.data()?.lista || "[]"); } catch { S.dabTL = []; }
    if (!S.dabTL.length) { const m = await getDoc(doc(db, "proy_config", "dabT")); if (m.exists()) { const x = m.data(); S.dabTL = [{ id: "v1", fecha: x.fecha, por: x.por || "", nom: dabTNom(x) }]; } }
    dabTHistPintar(); if (S.dabTL.length) await dabTAbrir(S.dabTL[S.dabTL.length - 1].id);
  } catch (e) { avisar(e); } if ($("dabSuc").value === "*") pintarDab(); }
const dabTQ = (p, f) => { const y = p.s.get(f); return y ? dabTFin(y) : +(S.dabTd.get(f + "|" + p.c) || 0); };   // también las casillas que no pidieron (puestas a mano)
const dabTFin = y => { const k = y.f + "|" + y.c; return S.dabTd.has(k) ? +S.dabTd.get(k) || 0 : y.sug || 0; };
function dabTGuardarDec() { clearTimeout(S.dabTtm); $("dabTMarca").textContent = "guardando…";
  S.dabTtm = setTimeout(async () => { try { await setDoc(doc(db, "proy_config", dabTDocs(S.dabT?.id || "v1").d), { snap: S.dabT?.fecha || "", datos: JSON.stringify([...S.dabTd]), actualizado: new Date().toISOString() }); $("dabTMarca").textContent = "✓ guardado"; }
    catch (e) { $("dabTMarca").textContent = ""; avisar(e); } }, 600); }
const dabTNom = T => [T.modo === "cero" ? "🚨 En cero con stock en droguería" : T.modo === "r7" ? "⚡ Urgente (en cero, urgencia o se acaba en 7 d)" : "", T.lin, T.fam, T.exL?.length ? "sin " + T.exL.join(", ") : "", T.exS?.length ? "sin " + T.exS.map(corto).join(", ") : ""].filter(Boolean).join(" · ") || "todo";
// ⚡ URGENTE, SIMPLE (sin las demás lógicas): de TODAS las sucursales, lo que está en 0, tiene urgencia pendiente o se le acaba en menos de 7 días,
// y droguería tiene. Cantidad: para 30 días con lo vendido en los últimos 45 días, menos su stock (urgencia sin venta: lo que pidió)
// ¿POR QUÉ NO ALCANZÓ SU ÚLTIMA ENTREGA? (para «⚡ Urgente»): 1 la factura llegó después de su entrega · 2 vendió de más (lo de un mes en menos)
// · 3 no se le envió · 4 se le envió poco · 5 sin causa clara. Devuelve [[n, texto], …]
const DAB_CAU = { 1: "Factura llegó después", 2: "Vendió de más", 3: "No se le envió", 4: "Se envió poco", 5: "Sin causa clara" };
// «su última entrega» = la ÚLTIMA ATENCIÓN CERRADA de la sucursal en Daniel (fecha y lo que se decidió enviar). Si no hay, el último envío del kardex.
function dabCausas(f, c, st, rit, w, vt, prev) {
  const hoy = fLoc(new Date()).slice(0, 10), dia = s => Math.round((new Date(hoy + "T12:00:00") - new Date(String(s).slice(0, 10) + "T12:00:00")) / 864e5), fd = s => String(s).slice(0, 10).split("-").reverse().join("/");
  const uc = sgUltComp(c), out = [], n1 = v => nf(Math.round(v * 10) / 10);
  const ms = (vt?.meses || []).map(([, v]) => +v || 0), mensual = ms.length && ms.some(v => v > 0) ? ms.reduce((a, v) => a + v, 0) / ms.length : rit * 30;
  let A = null, q = null, txt = "";
  if (prev?.e?.fecha) { A = fLoc(new Date(prev.e.fecha)).slice(0, 10); const pv = prev.M.get(c); q = pv ? pv.q : 0; txt = `su última atención (cerrada el ${fd(A)})`; }
  else { const ue = dabUltEnv(f, c); if (ue) { A = ue.f; q = ue.q; txt = `su último envío (${fd(A)})`; } }
  const dd = A ? dia(A) : null;
  if (uc && dia(uc.f) <= 60 && (!A || uc.f > A)) out.push([1, `la factura ingresó el ${fd(uc.f)} (${nf(uc.q)} u${uc.prov ? " · " + uc.prov : ""}), después de ${txt || "su última atención"}: droguería no tenía cuando se le atendió`]);
  let vd = null; if (A) try { vd = +(w?.ventaDesde?.(c, f, A)?.q ?? NaN); } catch {}
  const de2 = A && dd < 30 && mensual > 0 && vd >= mensual - 1e-9;
  if (de2) out.push([2, `desde ${txt}${q > 0 ? ` (se le envió ${nf(q)})` : ""} vendió ${n1(vd)} en ${nf(dd)} d: lo de un mes o más (vende ~${n1(mensual)} al mes)`]);
  if (!out.some(([k]) => k === 1) && (!A || !(q > 0))) out.push([3, A ? `en ${txt} no se le envió este producto` : "no tiene atenciones cerradas ni envíos: no se le envió"]);
  if (A && q > 0 && !de2 && mensual > 0 && q < mensual * .8) out.push([4, `en ${txt} se le envió ${nf(q)} y vende ~${n1(mensual)} al mes: se envió poco`]);
  if (!out.length) out.push([5, `en ${txt} se le envió ${nf(q)} y no se ve una causa clara (revisar)`]);
  return out; }
async function dabTRapido(li, fa) {
  const exS = new Set(dabTExVal("dabTExS")), exL = new Set(dabTExVal("dabTExL"));
  const sucs = FARMACIAS.filter(f => /^ALMACEN /.test(f) && !exS.has(f)), est = t => $("dabEst").textContent = t, filas = [], DR = 30, NR = 45, LIM = 7;
  const filtro = (c, n) => { if (!li && !fa && !exL.size) return true; const k = rpClasDe(n || prodCat(c)?.n || ""); return (!li || k.t === li) && (!fa || k.f === fa) && !exL.has(k.t); };
  $("dabTOk").disabled = true;
  try {
    const fr = $("fichaFrame"); if (!fr.src) fr.src = "proyeccion.html?solo=ficha&v=" + VERSION_PROY;
    est("Leyendo el historial de ventas…"); let o = null, w = null;
    for (let i = 0; i < 240 && !o; i++) { try { w = fr.contentWindow; o = w?.planDatos?.(); } catch {} if (!o) await new Promise(ok => setTimeout(ok, 500)); }
    if (!o) return est("No se pudo leer el historial. Intente de nuevo en unos segundos.");
    for (let i = 0; i < 60 && !S.karStock; i++) { est("Leyendo el stock del kardex…"); await new Promise(ok => setTimeout(ok, 500)); }
    est("Leyendo urgencias y envíos…"); try { await Promise.race([S.pedListo, new Promise(ok => setTimeout(ok, 8000))]); } catch {}
    if (!S.sg.env && !S.sg.cargando) sgCargarEnvios().catch(() => {});
    for (let i = 0; i < 360 && !S.sg.env; i++) { est("Leyendo los envíos del kardex… " + ($("sgEst").textContent.match(/\d+ %/)?.[0] || "")); await new Promise(ok => setTimeout(ok, 500)); }
    const hasta = o.dias?.hasta || fLoc(new Date()).slice(0, 10), dd = new Date(hasta + "T12:00:00"); dd.setDate(dd.getDate() - (NR - 1)); const desde = fLoc(dd).slice(0, 10);
    const nom = new Map(o.p.map(p => [p.c, p.n])), d60 = Date.now() - 60 * 864e5;
    for (const [i, f] of sucs.entries()) { est(`${corto(f)} (${i + 1} de ${sucs.length})…`); await new Promise(ok => setTimeout(ok, 0));
      const cods = new Set(o.p.map(p => p.c)); for (const d of S.ped?.datos || []) if (d.suc === f && d.cod && d.f && +d.f >= d60) cods.add(d.cod);
      let prev = null; try { prev = await dabPrevia(f); } catch {}   // su última atención cerrada (= su última entrega)
      for (const c of cods) { const drog = rpDrog(c) ?? 0; if (drog < 1) continue; const n = nom.get(c) || prodCat(c)?.n || c; if (!filtro(c, n)) continue;
        const st = +(S.karStock?.[c]?.[f]?.[0] || 0); let v = 0; try { v = +(w.ventaDesde(c, f, desde)?.q || 0); } catch {}
        const rit = v / NR, dias = rit > 0 ? st / rit : null;
        // urgencia: solo si SIGUE pendiente y de verdad lo requiere (no la que llegó y no rotó, ni la que ya tiene stock que le alcanza 7 d)
        let u = null; try { u = urgEst(f, c, { dias: 60, rot: true, cob: LIM }); } catch {} if (u && !((u.est === "falta" || u.est === "parcial" || u.est == null) && u.pend > 0)) u = null;
        const cero0 = st <= 0.01;   // EN CERO de verdad: ni una fracción (0.8 de caja no es cero)
        const cero = cero0 && v > 0, acaba = !cero0 && dias != null && dias <= LIM, urgN = u && (cero0 || rit === 0 || (dias != null && dias <= LIM));
        if (!cero && !acaba && !urgN) continue;
        let rec = rit > 0 ? Math.ceil(rit * DR - st - 1e-9) : 0; if (urgN) rec = Math.max(rec, u.pend); if (cero0) rec = Math.max(rec, 1); if (!(rec > 0)) continue;
        const pq = [`⚡ ${[cero ? "en cero" : "", acaba ? `se le acaba en ~${Math.max(0, Math.round(dias))} d` : "", urgN ? `urgencia pendiente (pidió ${nf(u.q)}${u.llego ? `, llegó ${nf(u.llego)}` : ""})` : ""].filter(Boolean).join(" · ")}`,
          rit > 0 ? `📊 vendió ${nf(Math.round(v * 10) / 10)} en ${NR} d → para ${DR} d: ${nf(Math.round(rit * DR * 10) / 10)} − stock ${nf(Math.round(st * 10) / 10)} = ${nf(rec)}` : `📊 sin ventas en ${NR} d: va lo que pidió en la urgencia (${nf(rec)})`];
        const pc = prodCat(c);
        const vt0 = (() => { try { return w.ventasRes?.(c, f) || null; } catch { return null; } })();
        filas.push({ f, c, n, l: pc?.ln || "", st, drog, ven: Math.round(v * 1000) / 1000, rit: Math.round(rit * 1000) / 1000, rec, de: urgN ? "Urgencia" : cero ? "En cero" : "Se acaba en 7 d", u: !!urgN, pq, nt: [], nk: [],
          qP: 0, qR: rit > 0 ? Math.max(0, Math.ceil(rit * DR - st - 1e-9)) : 0, qM: 0, vt: vt0, ue: null, lp: null, fc: rit, rec0: rec, puede: null, rep: null, cau: dabCausas(f, c, st, rit, w, vt0, prev) }); } }
    // NOTAS Y COMENTARIOS igual que en la atención de cada sucursal (urgencias, recepciones, vencimientos, módulo, notas de venta, canjes,
    // modo del laboratorio, último envío, lo que dijo la sucursal…): se leen de Daniel por sucursal, solo para estos productos. La cantidad sigue siendo la simple.
    const porF = new Map(); for (const y of filas) (porF.get(y.f) || porF.set(y.f, new Map()).get(y.f)).set(y.c, y);
    const ctx = {}; let k0 = 0;
    for (const [f, m] of porF) { k0++; let r = null;
      try { r = await dabCalcular({ f, ctx, D: DR, N: NR, filtro: c => m.has(c), noGuardar: true, est: t => est(`Notas y comentarios · ${corto(f)} (${k0} de ${porF.size}) · ${t}`) }); } catch (e) { console.error(e); }
      for (const z of r?.filas || []) { const y = m.get(z.c); if (!y) continue;
        Object.assign(y, { nt: (z.nt || []).map(n => n.t), nk: (z.nt || []).map(n => [n.k, n.t, n.q || ""]), qP: z.qP || 0, qM: z.qM || 0, ue: z.ue ?? null, lp: z.lp || null, vt: z.vt || y.vt, rep: z.rep || null, puede: z.puede ?? null });
        if (z.de && z.de !== y.de) y.pq.push(`ℹ️ en la atención por sucursal (Daniel) daba ${nf(z.rec || 0)} · ${z.de}`); } }
    // REPARTO de droguería entre todas: si no alcanza, primero la que se quedaría sin stock antes
    const porC = new Map(); for (const y of filas) (porC.get(y.c) || porC.set(y.c, []).get(y.c)).push(y);
    for (const l of porC.values()) { const d = Math.max(0, Math.floor((l[0].drog || 0) + 1e-9)), tot = l.reduce((a, y) => a + y.rec, 0);
      for (const y of l) y.sug = y.rec; if (tot <= d) continue; for (const y of l) y.sug = 0;
      let q = d; while (q > 0) { let b = null, bc = Infinity; for (const y of l) { if (y.sug >= y.rec) continue; const cv = (y.st + y.sug) / Math.max(y.rit, 1e-6); if (cv < bc) { bc = cv; b = y; } } if (!b) break; b.sug++; q--; }
      for (const y of l) y.pq.unshift(`⚖️ droguería tiene ${nf(d)} y las sucursales piden ${nf(tot)}: reparto por riesgo → ${nf(y.sug)} de ${nf(y.rec)}`); }
    est("Guardando el cuadro…");
    const T = { tipo: "dabT", fecha: new Date().toISOString(), por: dabQuien(), modo: "r7", lin: li, fam: fa, exL: [...exL], exS: [...exS], D: DR, N: NR, tope: 0, mas: "[]" }, js = JSON.stringify(filas), n = Math.ceil(js.length / 400000) || 1;
    const id = "c" + Date.now().toString(36), DD = dabTDocs(id);
    for (let i = 0; i < n; i++) await setDoc(doc(db, "proy_config", DD.p(i)), { d: js.slice(i * 400000, (i + 1) * 400000) });
    await setDoc(doc(db, "proy_config", DD.m), { ...T, partes: n });
    S.dabT = { ...T, id, partes: n, filas }; S.dabTd = new Map(); await setDoc(doc(db, "proy_config", DD.d), { snap: T.fecha, datos: "[]", actualizado: T.fecha });
    S.dabTL.push({ id, fecha: T.fecha, por: T.por, nom: dabTNom(T), uds: filas.reduce((s2, y) => s2 + (y.sug || 0), 0) });
    await setDoc(doc(db, "proy_config", "dabTh"), { tipo: "dabTh", lista: JSON.stringify(S.dabTL), actualizado: T.fecha }); dabTHistPintar();
    est(""); toast(`Urgente: ${filas.length} productos-sucursal. Guardado en «Cuadros guardados».`);
  } catch (e) { avisar(e); est("Error: " + (e.message || e)); } finally { $("dabTOk").disabled = false; pintarDab(); } }
async function dabTCalcular() {
  const li = $("dabTLin").value, fa = $("dabTFam").value, modo = $("dabTModo").value; if (modo === "r7") return dabTRapido(li, fa); if (modo !== "cero" && !li && !fa) return toast("Elija la línea o la familia (por ejemplo PAÑALES).");
  const exS = new Set(dabTExVal("dabTExS")), exL = new Set(dabTExVal("dabTExL"));
  const sucs = FARMACIAS.filter(f => /^ALMACEN /.test(f) && !exS.has(f)), ctx = {}, est = t => $("dabEst").textContent = t, filas = [], tope = +$("dabTope").value || 0;
  const filtro = (c, n) => { if (!li && !fa && !exL.size) return true; const k = rpClasDe(n || prodCat(c)?.n || ""); return (!li || k.t === li) && (!fa || k.f === fa) && !exL.has(k.t); };
  // «en cero»: solo lo que la sucursal tiene en 0 y droguería sí tiene
  const filtroF = f => modo !== "cero" ? filtro : (c, n) => +(S.karStock?.[c]?.[f]?.[0] || 0) < 1 && (rpDrog(c) ?? 0) >= 1 && filtro(c, n);
  let D = 30, N = 30; $("dabTOk").disabled = true;
  try {
    for (const [i, f] of sucs.entries()) {
      const r = await dabCalcular({ f, ctx, filtro: filtroF(f), noGuardar: true, est: t => est(`${corto(f)} (${i + 1} de ${sucs.length}) · ${t}`) });
      if (!r) return toast("No se pudo calcular " + corto(f) + ": " + $("dabEst").textContent); D = r.D; N = r.N;
      for (const y of r.filas) { const rit = y.fc > 0 ? y.fc : y.ven > 0 ? y.ven / N : 0, u = !!(y.u && y.u.est !== "ok"), pq = [...(y.pq || [])]; let rec = y.rec || 0;
        if (modo === "cero" && !(rec > 0) && !u && !(y.ven > 0)) continue;   // en cero pero no lo requiere (ni movimiento, ni cálculo, ni urgencia)
        if (modo === "cero") pq.unshift(`🚨 en cero en ${corto(f)}; droguería tiene ${nf(y.drog)} · ${[rec > 0 ? "lo requiere por cálculo" : "", y.ven > 0 ? `vendió ${nf(y.ven)} en ${N} d` : "", u ? "tiene urgencia" : ""].filter(Boolean).join(" · ")}`);
        if (tope && rec > 0 && rit > 0 && y.st / rit > tope && !u && !/asignaci|Cantidad fija/.test(y.de || "")) { pq.unshift(`⏸️ ya le alcanza ${Math.round(y.st / rit)} días (más de ${tope}): no se atiende (recomendaba ${rec})`); rec = 0; }
        filas.push({ f, c: y.c, n: y.n, l: y.l, st: y.st, drog: y.drog, ven: y.ven, rit: Math.round(rit * 1000) / 1000, rec, de: y.de, u, pq: pq.slice(0, 14), nt: (y.nt || []).map(n => n.t),
          nk: (y.nt || []).map(n => [n.k, n.t, n.q || ""]), qP: y.qP || 0, qR: y.qR || 0, qM: y.qM || 0, vt: y.vt || null, ue: y.ue ?? null, lp: y.lp || null, fc: y.fc ?? null, rec0: y.rec || 0, puede: y.puede ?? null, rep: y.rep || null }); }
    }
    // REPARTO de droguería entre TODAS las sucursales (lo que piden de verdad): primero la que se quedaría sin stock antes
    const porC = new Map(); for (const y of filas) (porC.get(y.c) || porC.set(y.c, []).get(y.c)).push(y);
    for (const l of porC.values()) { const d = Math.max(0, Math.floor((l[0].drog || 0) + 1e-9)), pid = l.filter(y => y.rec > 0), tot = pid.reduce((a, y) => a + y.rec, 0);
      for (const y of l) y.sug = y.rec; if (tot <= d) continue; for (const y of pid) y.sug = 0;
      let q = d; while (q > 0) { let b = null, bc = Infinity; for (const y of pid) { if (y.sug >= y.rec) continue; const cv = (y.st + y.sug) / Math.max(y.rit, 1e-6); if (cv < bc) { bc = cv; b = y; } } if (!b) break; b.sug++; q--; }
      for (const y of pid) y.pq.unshift(`⚖️ droguería tiene ${nf(d)} y las sucursales piden ${nf(tot)}: reparto por riesgo → ${nf(y.sug)} de ${nf(y.rec)}`); }
    // los demás productos de la línea / familia que HAY en droguería aunque ninguna sucursal los pidió (para poder enviarles a mano)
    const ya = new Set(filas.map(y => y.c)), mas = modo === "cero" ? [] : (S.catalogo || []).filter(p => !ya.has(p.c) && (rpDrog(p.c) ?? 0) >= 1 && filtro(p.c, p.n)).map(p => ({ c: p.c, n: p.n, l: p.ln || "", drog: Math.round((rpDrog(p.c) ?? 0) * 10) / 10 }));
    est("Guardando el cuadro…");
    const T = { tipo: "dabT", fecha: new Date().toISOString(), por: dabQuien(), modo, lin: li, fam: fa, exL: [...exL], exS: [...exS], D, N, tope, mas: JSON.stringify(mas) }, js = JSON.stringify(filas), n = Math.ceil(js.length / 400000) || 1;
    const id = "c" + Date.now().toString(36), DD = dabTDocs(id);
    for (let i = 0; i < n; i++) await setDoc(doc(db, "proy_config", DD.p(i)), { d: js.slice(i * 400000, (i + 1) * 400000) });
    await setDoc(doc(db, "proy_config", DD.m), { ...T, partes: n });
    S.dabT = { ...T, id, partes: n, filas }; S.dabTd = new Map(); await setDoc(doc(db, "proy_config", DD.d), { snap: T.fecha, datos: "[]", actualizado: T.fecha });
    S.dabTL.push({ id, fecha: T.fecha, por: T.por, nom: dabTNom(T), uds: filas.reduce((s2, y) => s2 + (y.sug || 0), 0) });
    await setDoc(doc(db, "proy_config", "dabTh"), { tipo: "dabTh", lista: JSON.stringify(S.dabTL), actualizado: T.fecha }); dabTHistPintar();
    est(""); toast("Cuadro calculado y guardado en «Cuadros guardados» (los anteriores se conservan).");
  } catch (e) { avisar(e); est("Error: " + (e.message || e)); } finally { $("dabTOk").disabled = false; pintarDab(); } }
function dabTVis() { const T = S.dabT; if (!T) return { prods: [], sucs: [] }; const q = norm($("dabTQ").value).trim(), van = $("dabTVan").checked, m = new Map();
  for (const y of T.filas) { if (q && !norm(`${y.c} ${y.n} ${y.l}`).includes(q)) continue; const p = m.get(y.c) || m.set(y.c, { c: y.c, n: y.n, l: y.l, drog: y.drog, s: new Map() }).get(y.c); p.s.set(y.f, y); }
  let mas = []; try { mas = JSON.parse(T.mas || "[]"); } catch {}
  for (const p of mas) if (!m.has(p.c) && (!q || norm(`${p.c} ${p.n} ${p.l}`).includes(q))) m.set(p.c, { ...p, s: new Map() });
  let prods = [...m.values()]; if (van) prods = prods.filter(p => FARMACIAS.some(f => dabTQ(p, f) > 0));
  prods.sort((a, b) => a.l.localeCompare(b.l, "es") || a.n.localeCompare(b.n, "es"));
  const exS = new Set(T.exS || []); return { prods, sucs: FARMACIAS.filter(f => /^ALMACEN /.test(f) && !exS.has(f)) }; }
// INDICADORES de «⚡ Urgente»: cuántos productos (y unidades a enviar) por cada causa, por sucursal
function dabCauInd(T, sucs) { const ks = [1, 2, 3, 4, 5], m = new Map(), tot = new Map(ks.map(k => [k, { n: 0, q: 0 }])); let N0 = 0;
  for (const y of T.filas) { if (!sucs.includes(y.f)) continue; N0++; const r = m.get(y.f) || m.set(y.f, new Map(ks.map(k => [k, { n: 0, q: 0 }]))).get(y.f), q = dabTFin(y);
    for (const k of new Set((y.cau || []).map(([k2]) => k2))) { r.get(k).n++; r.get(k).q += q; tot.get(k).n++; tot.get(k).q += q; } }
  if (!N0) return ""; const pc = n => N0 ? Math.round(n / N0 * 100) : 0, cel = x => `<td class="der">${x.n ? `<b>${nf(x.n)}</b> <small class="muted">· ${nf(x.q)} u</small>` : '<span class="muted">–</span>'}</td>`;
  return `<details class="dab-ind" open><summary>📊 Indicadores: por qué no alcanzó la última entrega · ${nf(N0)} productos-sucursal</summary>
    <div class="dab-ind-k">${ks.map(k => `<div class="cau cau-${k}"><b>${k}. ${esc(DAB_CAU[k])}</b><span><b>${nf(tot.get(k).n)}</b> (${pc(tot.get(k).n)} %) · ${nf(tot.get(k).q)} u</span></div>`).join("")}</div>
    <div class="tabla-scroll"><table class="tabla dab-ind-t"><thead><tr><th>Sucursal</th>${ks.map(k => `<th class="der"><span class="cau-p cau-${k}">${k}</span> ${esc(DAB_CAU[k])}</th>`).join("")}</tr></thead>
    <tbody>${[...m].sort((a, b) => corto(a[0]).localeCompare(corto(b[0]), "es")).map(([f, r]) => `<tr><td><b>${esc(corto(f))}</b></td>${ks.map(k => cel(r.get(k))).join("")}</tr>`).join("")}</tbody></table></div>
    <small class="muted">Un producto puede tener más de una causa. Productos-sucursal = cada producto en cada sucursal. Las unidades son las que van en este cuadro.</small></details>`; }
function dabTPintar() { dabTCargar(); dabTOpc(); if (!S.rpClas && !S.dab.clasP) S.dab.clasP = window.cargarClasificacion?.().then(c => { S.rpClas = c; if (S.vista === "vDab") pintarDab(); }).catch(() => {});
  const T = S.dabT; $("dabRes").innerHTML = "";
  if (!T) { $("dabTabla").innerHTML = '<tbody><tr class="vacia"><td>Elija <b>qué calcular</b>: por <b>línea / familia</b> (por ejemplo PAÑALES), o <b>🚨 los que están en cero</b> en la sucursal con stock en droguería y que lo requieren (por movimiento, por cálculo o por urgencia; se puede juntar con una línea). Luego presione «Calcular todas las sucursales»: se calcula cada sucursal con las mismas reglas de Daniel, solo esos productos, y lo de droguería se reparte entre todas.</td></tr></tbody>'; return; }
  if (escribiendo("dabTabla", pintarDab)) return;
  const { prods, sucs } = dabTVis(), tS = new Map(); let tt = 0, cos = 0;
  $("dabEst").innerHTML = `🏬 <b>Todas las sucursales · ${esc(dabTNom(T))}</b> · calculado el ${esc(dabFh(T.fecha))} por ${esc(T.por || "")} · ventas ${T.N} d · atender para ${T.D} d${T.tope ? ` · no atender si le alcanza más de ${T.tope} d` : ""} · escriba la cantidad en la casilla para cambiarla (se guarda sola)`;
  const filas = prods.map(p => { let tot = 0; const cel = sucs.map(f => { const y = p.s.get(f); if (!y) { const st = +(S.karStock?.[p.c]?.[f]?.[0] || 0), qm = dabTQ(p, f); tot += qm; tS.set(f, (tS.get(f) || 0) + qm); cos += qm * (+(S.karProd?.[p.c]?.[2]) || 0);
        return `<td class="q${qm > 0 ? " cam" : " vacio"}" title="${esc(corto(f))}: no pidió nada (stock ${nf(Math.round(st * 10) / 10)}). Si quiere enviarle, escriba la cantidad."><input type="number" min="0" step="1" value="${qm || ""}" placeholder="–" data-dtf="${esc(f)}" data-dtc="${esc(p.c)}"><small>st ${nf(Math.round(st * 10) / 10)}${qm > 0 ? " · a mano" : ""}</small></td>`; }
      const q = dabTFin(y), cam = S.dabTd.has(f + "|" + p.c) && q !== (y.sug || 0), du = y.rit > 0 ? Math.round(y.st / y.rit) : null; tot += q; tS.set(f, (tS.get(f) || 0) + q); cos += q * (+(S.karProd?.[p.c]?.[2]) || 0);
      const tip = [`${corto(f)} · stock ${nf(y.st)}${du != null ? ` (le alcanza ${du} d)` : ""}${q > 0 && y.rit > 0 ? ` · con lo que va (${nf(q)}) le alcanza ${nf(Math.round((y.st + q) / y.rit))} d` : ""} · vendió ${nf(y.ven)} en ${T.N} d`, `Recomienda ${nf(y.sug || 0)}${y.rec !== y.sug ? ` (pedía ${nf(y.rec)})` : ""} · ${y.de || ""}`, ...y.nt, ...y.pq].join("\n");
      return `<td class="q${cam ? " cam" : ""}${y.u ? " u" : ""}" title="${esc(tip)}"><input type="number" min="0" step="1" value="${q}" data-dtf="${esc(f)}" data-dtc="${esc(p.c)}"><small>st ${nf(y.st)}${du != null ? ` · ${du} d` : " · sin venta"}${q > 0 && y.rit > 0 ? ` · <b>con ${nf(q)}: ${nf(Math.round((y.st + q) / y.rit))} d</b>` : ""}${cam ? ` · rec ${nf(y.sug || 0)}` : ""}${y.u ? " · ⚡" : ""}</small></td>`; });
    tt += tot; return `<tr><td class="p"><a href="#" data-fichap="${esc(p.c)}"><b>${esc(p.n)}</b></a><br><small class="muted">${esc(p.c)} · ${esc(p.l)}${auxDe(p.c, p.l) ? " · " + esc(auxTxt(auxDe(p.c, p.l))) : ""}</small></td><td class="der"><b>${nf(p.drog)}</b></td>${cel.join("")}<td class="der"><b>${nf(tot)}</b>${tot > p.drog ? `<br><small class="falta">faltan ${nf(Math.ceil(tot - p.drog))}</small>` : ""}</td></tr>`; });
  $("dabRes").innerHTML = `<div class="ent-card"><b>${nf(prods.length)}</b><span>productos</span></div><div class="ent-card"><b>${nf(tt)}</b><span>unidades a enviar · S/ ${nf(Math.round(cos))}</span></div><div class="ent-card"><b>${nf(sucs.filter(f => tS.get(f) > 0).length)}</b><span>sucursales reciben</span></div>`;
  if (T.modo === "r7") $("dabRes").innerHTML += dabCauInd(T, sucs);
  $("dabTSucL").hidden = $("dabTVista").value !== "lista";
  if ($("dabTVista").value === "lista") return dabTLista(prods, sucs);
  $("dabTabla").className = "tabla dabt";
  $("dabTabla").innerHTML = `<thead><tr><th>Producto</th><th class="der">Drog.</th>${sucs.map(f => `<th class="q">${esc(corto(f))}</th>`).join("")}<th class="der">Total</th></tr></thead><tbody>` +
    (filas.length ? filas.join("") + `<tr class="tot"><td>Total (${nf(prods.length)} productos)</td><td></td>${sucs.map(f => `<td class="q">${nf(tS.get(f) || 0)}</td>`).join("")}<td class="der">${nf(tt)}</td></tr>` : `<tr class="vacia"><td colspan="${sucs.length + 3}">No hay productos con estos filtros.</td></tr>`) + "</tbody>"; }
// LISTA (como la de una sucursal): una fila por sucursal y producto, con la columna Sucursal al inicio y las mismas columnas que por sucursal
function dabTLista(prods, sucs) { const T = S.dabT, fs = $("dabTSucF"), van = $("dabTVan").checked;
  if (fs.options.length !== sucs.length + 1) { const v = fs.value; fs.innerHTML = '<option value="">Todas</option>' + sucs.map(f => `<option value="${esc(f)}">${esc(corto(f))}</option>`).join(""); fs.value = v; }
  if (!S.sg?.env && !S.sg?.cargando) sgCargarEnvios().then(() => { if (S.vista === "vDab") pintarDab(); }).catch(() => {});
  const n1 = v => nf(Math.round((+v || 0) * 10) / 10), fd = s => String(s).slice(0, 10).split("-").reverse().join("/"), l = [], lk = !!T.cerrado;
  let fr = null; try { fr = $("fichaFrame").contentWindow; } catch {}
  for (const f of sucs) { if (fs.value && f !== fs.value) continue;
    for (const p of prods) { const y = p.s.get(f), q = dabTQ(p, f); if (!y && !(q > 0)) continue; if (van && !(q > 0)) continue; l.push({ f, p, y, q }); } }
  const filas = l.slice(0, 2000).map(({ f, p, y, q }) => { const k = f + "|" + p.c, st = y ? y.st : Math.round((+(S.karStock?.[p.c]?.[f]?.[0]) || 0) * 10) / 10, rit = y?.rit || 0, sug = y ? y.sug || 0 : 0;
    const cam = S.dabTd.has(k) && q !== sug, du = rit > 0 ? Math.round(st / rit) : null, dc = rit > 0 && q > 0 ? Math.round((st + q) / rit) : null, cc = v => v == null ? "" : v < 7 ? "rojo-t" : v > 120 ? "amb-t" : "";
    const ue = y?.ue !== undefined && y?.ue !== null ? y.ue : dabUltEnv(f, p.c), uc = sgUltComp(p.c), lpo = labPolDe(p.c), lp = y?.lp || (lpo ? { m: lpo.siempre?.includes(f) ? "historico" : lpo.modo, t: lpo.tags || [], com: lpo.com || "" } : null);
    let vt = y?.vt || null; if (!vt) try { vt = fr?.ventasRes?.(p.c, f) || null; } catch {}
    const nts = y?.nk ? y.nk.map(([kk, t, qq]) => `<div class="rp-nota ${esc(kk)}">${esc(t)}${qq ? ` <small>${esc(qq)}</small>` : ""}</div>`) : (y?.nt || []).map(t => `<div class="rp-nota">${esc(t)}</div>`);
    const dUe = ue ? Math.round((new Date(fLoc(new Date()).slice(0, 10) + "T12:00:00") - new Date(ue.f + "T12:00:00")) / 864e5) : 0;
    return `<tr class="${cam ? "dab-cam" : y?.u ? "dab-u" : nts.length ? "dab-n" : ""}"><td class="dabt-suc"><b>${esc(corto(f))}</b></td>
      <td class="p"><a href="#" data-fichap="${esc(p.c)}" data-fichaf="${esc(f)}"><b>${esc(p.n)}</b></a><br><small class="muted">${esc(p.c)} · ${esc(p.l)}</small>${auxDe(p.c, p.l) ? ` <span class="chip azul">Aux. ${auxDe(p.c, p.l)}</span>` : ""}<div class="lp-fila">${labChip(lp, true)}${canjeChip(p.c)}</div>${uc ? `<div class="dab-uc">📥 Último ingreso: <b>${fd(uc.f)}</b>${uc.q ? ` · ${nf(Math.round(uc.q * 10) / 10)} u` : ""}${uc.prov ? ` · ${esc(uc.prov)}` : ""}</div>` : ""}</td>
      <td class="dab-dec">${cam ? `<b class="dab-q">${nf(q)}</b> <small class="muted">${q === 0 ? "no se envía" : "cambiado"} (recomendaba ${nf(sug)})</small>${lk ? "" : ` <button type="button" class="ab-x rp-desh" data-dtx="${esc(k)}" title="Volver a lo recomendado">↺</button>`}`
        : `<b class="dab-q ${q > 0 ? "" : "muted"}">${nf(q)}</b> <small class="muted">${q > 0 ? (y ? "va así" : "a mano") : "no va"}</small>`}${y?.u ? '<br><small class="rojo-t">⚡ urgencia</small>' : ""}
        ${lk ? "" : `<div class="rp-eleg">${q > 0 ? `<button type="button" class="rp-b del-b" data-dtno="${esc(k)}" title="No se envía">✕ no enviar</button>` : ""}<span class="rp-kp" data-dkpc="${esc(k)}"><span class="rp-kpv" title="Clic para borrar">${esc(S.dab.kp.get(k) || "")}</span>${[1, 2, 3, 4, 5, 6, 7, 8, 9, 0].map(d => `<button type="button" data-dkp="${d}">${d}</button>`).join("")}<button type="button" class="rp-kpok" data-dkpok title="Guardar esta cantidad">↵</button></span></div>`}</td>
      <td class="der rp-stk ${st < 1 ? "rojo-t" : ""}"><b>${n1(st)}</b></td>
      <td class="der dab-dura">${du == null ? '<span class="muted">sin venta</span>' : `<b class="${cc(du)}">${nf(du)} d</b>${dc != null ? ` <span class="${cc(dc)}">(${nf(dc)} d)</span>` : ""}`}</td>
      <td class="dab-ue">${ue === undefined ? '<span class="muted">leyendo kardex…</span>' : !ue ? '<span class="muted">sin envíos recientes</span>' : `<b>${fd(ue.f)}</b><br><small class="${dUe > 60 ? "rojo-t" : "muted"}">${nf(ue.q)} u · hace ${nf(dUe)} d</small>`}</td>
      <td class="sg-vta">${dabVtTxt(vt)}</td>
      <td class="der">${p.drog >= 1 ? `<b>${n1(p.drog)}</b>` : `<span class="rojo-t">${n1(p.drog)}</span>`}</td>
      <td class="rp-notas">${nts.join("")}</td>${T.modo === "r7" ? `
      <td class="dab-cau">${(y?.cau || []).map(([k2, t]) => `<div class="cau cau-${k2}"><b>${k2}. ${esc(DAB_CAU[k2])}</b><br><small>${esc(t)}</small></div>`).join("")}</td>` : ""}
      <td class="der">${y?.qR ? nf(y.qR) : '<span class="muted">0</span>'}${y?.ven ? `<br><small class="muted">vendió ${n1(y.ven)}</small>` : ""}</td>
      <td class="der">${y?.qM ? nf(y.qM) : '<span class="muted">0</span>'}</td>
      <td class="der">${y?.qP ? nf(y.qP) : '<span class="muted">0</span>'}</td>
      <td class="der dab-rec"><b>${nf(sug)}</b><br><small class="muted">${esc(y?.de || "a mano")}</small>${y && y.rec > sug ? `<br><small class="rojo-t">alcanza ${nf(sug)} de ${nf(y.rec)}</small>` : ""}${y?.rep?.length ? `<div class="dab-otras">${y.rep.map(z => `<span class="pl-r ${z.env >= z.nec ? "ok" : z.env > 0 ? "par" : "no"}">${esc(corto(z.f))} ${nf(z.env)}/${nf(z.nec)} <small>(${n1(z.stk)})</small></span>`).join("")}</div>` : ""}</td>
      <td class="pl-pq">${(y?.pq || []).map(t => `<div>${esc(t)}</div>`).join("")}</td></tr>`; });
  $("dabTabla").className = "tabla dabt-l";
  $("dabTabla").innerHTML = `<thead><tr><th>Sucursal</th><th>Producto</th><th>Se atiende<br><small>(cambie solo si quiere)</small></th><th class="der">Stock suc.</th><th class="der">Le alcanza<br><small>(con lo que va)</small></th><th>Último envío<br><small>a la sucursal</small></th><th>Ventas (3 meses · este mes por semanas)</th><th class="der">Drog.</th><th>Notas y comentarios</th>${T.modo === "r7" ? "<th>¿Por qué no alcanzó<br><small>su última entrega?</small></th>" : ""}<th class="der">Reporte<br><small>venta ${T.N} d → ${T.D} d − stock</small></th><th class="der">Módulo<br><small>suc.</small></th><th class="der">Planif.<br><small>${T.D} d</small></th><th class="der">Recomienda</th><th>Por qué</th></tr></thead><tbody>` +
    (filas.length ? filas.join("") : '<tr class="vacia"><td colspan="14">No hay productos con estos filtros.</td></tr>') + "</tbody>"; }
// teclado, «no enviar» y «↺» de la lista de todas las sucursales (la clave es «sucursal|código»)
const dabTPonerQ = (k, q) => { if (!S.dabT) return; if (S.dabT.cerrado) return toast("🔒 Cuadro cerrado."); const [f, c] = k.split("|"), y = S.dabT.filas.find(z => z.f === f && z.c === c);
  if (q == null || q === (y ? y.sug || 0 : 0)) S.dabTd.delete(k); else S.dabTd.set(k, q); S.dab.kp.delete(k); dabTGuardarDec(); pintarDab(); };
$("dabTabla").addEventListener("click", e => { if ($("dabSuc").value !== "*") return;
  const no = e.target.closest("[data-dtno]"); if (no) return dabTPonerQ(no.dataset.dtno, 0);
  const x = e.target.closest("[data-dtx]"); if (x) return dabTPonerQ(x.dataset.dtx, null);
  const kc = e.target.closest("[data-dkpc]")?.dataset.dkpc; if (!kc?.includes("|")) return;
  if (e.target.closest("[data-dkpok]")) { const v = S.dab.kp.get(kc); if (v == null || v === "") return toast("Marque la cantidad con los números."); dabTPonerQ(kc, +v); } }, true);
$("dabTVista").addEventListener("change", () => pintarDab()); $("dabTSucF").addEventListener("change", () => pintarDab());
$("dabTOk").addEventListener("click", dabTCalcular);
$("dabTHist").addEventListener("change", () => { const id = $("dabTHist").value; if (id) dabTAbrir(id).catch(avisar); });
["dabTQ", "dabTVan"].forEach(id => $(id).addEventListener("input", () => pintarDab()));
$("dabTabla").addEventListener("change", e => { const i = e.target.closest("[data-dtf]"); if (!i || !S.dabT) return; const y = S.dabT.filas.find(z => z.f === i.dataset.dtf && z.c === i.dataset.dtc);
  if (S.dabT.cerrado) return toast("🔒 Cuadro cerrado.");
  const q = Math.max(0, Math.round(+i.value || 0)), k = i.dataset.dtf + "|" + i.dataset.dtc; if (q === (y ? y.sug || 0 : 0)) S.dabTd.delete(k); else S.dabTd.set(k, q); dabTGuardarDec(); pintarDab(); });
$("dabTabla").addEventListener("keydown", e => { const i = e.target.closest("[data-dtf]"); if (!i || e.key !== "Enter") return; e.preventDefault(); const l = [...$("dabTabla").querySelectorAll("[data-dtf]")], n = l[l.indexOf(i) + 1]; i.blur(); setTimeout(() => { const m = [...$("dabTabla").querySelectorAll("[data-dtf]")][l.indexOf(i) + 1]; m?.focus(); m?.select(); }, 50); });
$("dabTXlsR").addEventListener("click", () => { const T = S.dabT; if (!T) return toast("Primero calcule."); const { prods, sucs } = dabTVis(), l = [];
  for (const f of sucs) for (const p of prods) { const q = dabTQ(p, f); if (q > 0) l.push({ Sucursal: corto(f), "Código": p.c, Producto: p.n, Laboratorio: p.l, Auxiliar: auxTxt(auxDe(p.c, p.l)), Cantidad: q }); }
  if (!l.length) return toast("No hay nada para enviar."); excelDe(l, "A enviar", "todas_sucursales_" + norm(dabTNom(T)).replace(/[^A-Z0-9]+/g, "_").toLowerCase()); });
$("dabTXlsM").addEventListener("click", () => { const T = S.dabT; if (!T) return toast("Primero calcule."); const { prods, sucs } = dabTVis();
  excelDe(prods.map(p => { const o = { "Código": p.c, Producto: p.n, Laboratorio: p.l, "Droguería": p.drog }; let t = 0; for (const f of sucs) { const y = p.s.get(f), q = dabTQ(p, f); t += q; o[corto(f)] = q; o["Stock " + corto(f)] = y ? y.st : +(S.karStock?.[p.c]?.[f]?.[0] || 0); } o.Total = t; return o; }), "Cuadro", "cuadro_" + norm(dabTNom(T)).replace(/[^A-Z0-9]+/g, "_").toLowerCase()); });
$("dabSuc").addEventListener("change", () => dabAbrirSuc($("dabSuc").value));
$("dabHist").addEventListener("change", () => { const f = $("dabSuc").value, e = (S.dab.lista || []).find(x => x.id === $("dabHist").value); if (f && e) { $("dabEst").textContent = "Abriendo la atención guardada…"; dabCargar(f, e).catch(avisar); } });
$("dabCerrar").addEventListener("click", dabCerrar); $("dabReabrir").addEventListener("click", dabReabrir);
const dabTopePoner = v => { if (S.dab.res?.cerrada) { $("dabTope").value = S.dab.tope || ""; return toast("🔒 Esta atención está cerrada: no se puede cambiar."); }
  S.dab.tope = Math.max(0, Math.round(+v || 0)); $("dabTope").value = S.dab.tope || ""; if (S.dab.res) dabGuardar(); pintarDab(); };
$("dabTope").addEventListener("change", () => dabTopePoner($("dabTope").value));
$("dabTopeB").addEventListener("click", e => { const b = e.target.closest("[data-dabt]"); if (b) dabTopePoner(b.dataset.dabt); });
$("dabRes").addEventListener("click", e => { const b = e.target.closest("[data-dabv]"); if (!b) return; const v = b.dataset.dabv; $("dabVer").value = $("dabVer").value === v ? "" : v;
  if (S.dab.modo === "env") S.dab.modo = "rev"; pintarDab(); $("dabTabla").scrollIntoView({ behavior: "smooth", block: "start" }); });
$("dabDiasB").addEventListener("click", e => { const b = e.target.closest("[data-dabd]"); if (!b) return; $("dabDias").value = b.dataset.dabd; if (S.dab.res) dabCalcular(); else pintarDab(); });
$("dabNB").addEventListener("click", e => { const b = e.target.closest("[data-dabn]"); if (!b) return; $("dabN").value = b.dataset.dabn; if (S.dab.res) dabCalcular(); else pintarDab(); });
["dabDias", "dabN"].forEach(id => $(id).addEventListener("change", () => { if (S.dab.res) dabCalcular(); }));
$("dabVer").addEventListener("change", pintarDab); $("dabLabF").addEventListener("change", pintarDab); $("dabLin").addEventListener("change", pintarDab); $("dabFam").addEventListener("change", pintarDab); $("dabQ").addEventListener("input", pintarDab);
$("dabXlsR").addEventListener("click", async () => { const R = S.dab.res; if (!R) return; await lotListo(); const l = R.filas.filter(y => dabFin(y) > 0 && dabPasaClas(y)); if (!l.length) return toast("No hay nada para enviar.");
  const filas = l.map(y => ({ y, a: auxDe(y.c, y.l) || 0 })).sort((p, q) => (p.a || 99) - (q.a || 99) || p.y.l.localeCompare(q.y.l, "es") || p.y.n.localeCompare(q.y.n, "es"))
    .map(({ y, a }) => ({ "Código": y.c, Medicamento: y.n, Laboratorio: labAbr(y.l), Auxiliar: auxTxt(a), Cantidad: dabFin(y), "Vencimiento (más pronto)": (v => /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10).split("-").reverse().join("/") : v)(String(lotesDe(y.c)[0]?.[4] || "")) }));
  excelDe(filas, "Resumen", "resumen_" + corto(R.f).toLowerCase().replace(/\W+/g, "_")); });
$("dabXls").addEventListener("click", () => { const R = S.dab.res; if (!R) return; const l = dabVis(); if (!l.length) return toast("No hay nada para descargar.");
  const r1 = v => Math.round(v * 10) / 10;
  excelDe(l.map(y => { const d = dabCam(y); return { "Código": y.c, Medicamento: y.n, Laboratorio: y.l, Auxiliar: auxTxt(auxDe(y.c, y.l)), "Cómo se atiende (lab.)": y.lp ? (LAB_MODOS[y.lp.m] || [, y.lp.m])[1] + (y.lp.t?.length ? " · " + y.lp.t.map(t => LAB_TAGS[t] || t).join(", ") : "") : "sin política", "Stock sucursal": r1(y.st), "Último envío": (u => u ? u.f.split("-").reverse().join("/") + " (" + u.q + " u)" : "")(y.ue !== undefined ? y.ue : dabUltEnv(R.f, y.c)), "No se atiende por días": dabCorta(y) ? `ya le alcanza más de ${dabTopeD()} días` : "", "Le alcanza (días)": dabDura(y, 0) ?? "", "Con lo que va (días)": dabDura(y, dabFin(y)) ?? "", "Stock droguería": r1(y.drog),
    [`Vendió ${R.N} días`]: r1(y.ven), [`Reporte (${R.N} d − stock)`]: y.qR, "Módulo sucursal": y.qM, [`Planificador (${R.D} d)`]: y.qP, Recomienda: y.rec, "Sale de": y.de, "Alcanza (droguería)": y.puede,
    "Se atiende": dabFin(y), "Cómo": d ? (d.de === "no" ? "no se envía" : "cambiado por usted") : "lo recomendado",
    "Notas y comentarios": (y.nt || []).map(n => n.t).join(" · "), "Por qué": (y.pq || []).join(" · ") }; }), "Daniel", "daniel_" + corto(R.f).toLowerCase().replace(/\W+/g, "_")); });
/* ===================== VENTAS SUCURSALES (notas de venta) =====================
   Ventas que una sucursal hizo con NOTA DE VENTA porque no tenía el producto. La persona encargada registra, por sucursal,
   el N° de la nota de venta y el N° de la boleta; el sistema busca la boleta en el kardex (producto, cantidad, fecha, almacén)
   y estudia POR QUÉ no tenía: nunca se movió, droguería no tenía, no se le envió, tenía pero se acabó, se pidió y no llegó…
   Colección notas_venta/{id} = { suc, nv, bol, fecha, com, por, creado, estado, items: [{ cod, n, alm, fecha, q, doc, causa, det, causaM }] }
   Daniel Abastecimiento lo usa: lo vendido con nota de venta en 90 días cuenta como demanda que no se pudo atender. */
const VNS_CAUSAS = { tenia: ["✅", "Sí tenía stock en el sistema"], nunca: ["🆕", "Nunca se movió en la sucursal"], drog: ["🏭", "Droguería no tenía stock"], urg: ["⚡", "Se pidió (urgencia) y no llegó a tiempo"],
  acabo: ["📉", "Tenía pero se acabó (vendió más de lo normal)"], noenv: ["🚚", "No se le envió (droguería sí tenía)"], otro: ["❔", "Otro motivo"], nohay: ["🔎", "Boleta no encontrada en el kardex"] };
S.vns = { l: null, modo: "reg" };
function escucharVns() { if (S.vnsSub) return; S.vnsSub = true;
  S.subs.push(onSnapshot(collection(db, "notas_venta"), sn => { S.vns.l = sn.docs.map(d => ({ id: d.id, ...d.data() })); vnsRepasar(); if (S.vista === "vVns") pintarVns(); },
    e => { S.vnsSub = false; $("vnsEst").textContent = textoError(e); }));
  S.subs.push(() => { S.vnsSub = false; }); }
// VOLVER A BUSCAR SOLAS: una boleta no encontrada solo se busca otra vez si después se subió un kardex nuevo; de a una, en fila
// (antes se buscaban todas juntas cada vez que alguien abría el módulo y se acababan las lecturas del día).
const vnsCuota = e => e?.code === "resource-exhausted" || /quota|resource.exhausted|límite de lecturas/i.test(String(e?.message || e || ""));
// NOTA DE VENTA ANULADA: la boleta dice «ANULADO» o se marcó como anulada; no se busca en el kardex ni cuenta como venta sin stock
const vnsAnul = r => r?.estado === "anulado" || /^ANULAD[OA]S?$/i.test(String(r?.bol || "").trim());
const vnsPide = r => { if (vnsAnul(r)) return false; const viejo = !!S.karAct && String(r.buscado || "") < S.karAct;
  return (r.estado === "nohay" && viejo) || (r.estado === "ok" && (r.ver || 1) < 3) || (r.estado === "error" && (viejo || vnsCuota(r.err))); };
function vnsRepasar() { if (!S.vns?.l || S.prev) return; S.vns.re ||= new Set();
  for (const r of S.vns.l) { const k = r.id + "|" + (S.karAct || ""); if (!vnsPide(r) || S.vns.re.has(k)) continue; S.vns.re.add(k);
    S.vns.cola = (S.vns.cola || Promise.resolve()).then(async () => { const x = S.vns.l?.find(y => y.id === r.id); if (x && !S.vns.alto && vnsPide(x)) await vnsBuscar(x); }); } }
async function vnsFrame() { const fr = $("fichaFrame"); if (!fr.src) fr.src = "proyeccion.html?solo=ficha&v=" + VERSION_PROY;
  for (let i = 0; i < 240; i++) { let w = null; try { w = fr.contentWindow; } catch {} if (w?.kardexBuscarDoc && w?.kardexMovimientos) return w; await new Promise(r => setTimeout(r, 500)); }
  throw new Error("no se pudo abrir el kardex"); }
const vnsMes = (iso, k) => { const d = new Date(iso.slice(0, 7) + "-15T12:00:00"); d.setMonth(d.getMonth() + k); return d.toISOString().slice(0, 7); };
const vnsFra = c => +(S.karProd?.[c]?.[1]) || 1;
// POR QUÉ no tenía: con los movimientos del producto antes de la venta (stock de la sucursal y de droguería, último envío, ventas, urgencias)
async function vnsCausa(w, suc, it, fNv = "") {
  const Tv = String(it.fecha || "").slice(0, 19), fr = vnsFra(it.cod), iso = d => fLoc(d).slice(0, 10);
  const { movs } = await w.kardexMovimientos(it.cod, vnsMes(Tv, -5));
  // La nota de venta se hizo porque NO había: lo que entró a la sucursal desde el día de la nota (o de la venta, lo que sea antes)
  // hasta la venta es el traslado para cubrirla; se estudia el stock que había ANTES de ese traslado.
  const ini = [String(fNv || "").slice(0, 10), Tv.slice(0, 10)].filter(Boolean).sort()[0] || Tv.slice(0, 10);
  const ingQ = m => (+m.iE || 0) + (+m.iM || 0) / fr, cub = movs.filter(m => m.alm === suc && m.fecha >= ini && m.fecha < Tv && ingQ(m) > 0);
  const T = cub.length ? cub[0].fecha : Tv, d0 = new Date(T.slice(0, 10) + "T12:00:00"), antes = movs.filter(m => m.fecha < T);
  const st = m => Math.round(((+m.stE || 0) + (+m.stM || 0) / fr) * 100) / 100, ult = a => { const l = antes.filter(m => m.alm === a); return l.length ? l[l.length - 1] : null; };
  const uS = ult(suc), uD = ult("DROGUERIA FS"), stS = uS ? st(uS) : null, stD = uD ? st(uD) : null;
  const env = antes.filter(m => m.alm === suc && /^CARGO\s+(POR\s+)?ENVIO$/i.test(m.tipo || "")), ue = env[env.length - 1];
  const d90 = iso(new Date(d0 - 90 * 864e5)), d15 = iso(new Date(d0 - 15 * 864e5)), d21 = +d0 - 21 * 864e5;
  const vend = antes.filter(m => m.alm === suc && m.tipo === "DESCARGO POR VENTA" && m.fecha >= d90).reduce((a, m) => a + (+m.sE || 0) + (+m.sM || 0) / fr, 0);
  const tuvo = antes.some(m => m.alm === suc && m.fecha >= d15 && st(m) >= 1);
  const urg = (S.ped?.datos || []).some(d => d.suc === suc && d.cod === it.cod && d.f && +d.f >= d21 && +d.f <= +d0 + 864e5);
  const causa = stS != null && stS >= Math.max(1, it.q || 1) ? "tenia" : !(vend > 0) && !ue ? "nunca" : stD != null && stD < 1 ? "drog" : urg ? "urg" : tuvo ? "acabo" : "noenv";
  const det = [`stock de la sucursal antes: ${stS == null ? "sin movimientos" : nf(stS)}`, `droguería: ${stD == null ? "–" : nf(stD)}`, `último envío: ${ue ? ue.fecha.slice(0, 10).split("-").reverse().join("/") + " (" + nf(Math.round(((+ue.iE || 0) + (+ue.iM || 0) / fr) * 100) / 100) + ")" : "ninguno en 5 meses"}`, `vendió en 90 días: ${nf(Math.round(vend * 10) / 10)}`, ...(cub.length ? [`🚚 para cubrir la nota se le trasladó ${nf(Math.round(cub.reduce((s, m) => s + ingQ(m), 0) * 100) / 100)} el ${cub[0].fecha.slice(0, 16).replace(/^(\d+)-(\d+)-(\d+)/, "$3/$2/$1")}${cub[0].doc ? " (" + cub[0].doc + ")" : ""}`] : []), ...(urg ? ["tenía urgencia pedida"] : [])].join(" · ");
  return { causa, det }; }
async function vnsBuscar(r) {   // busca la boleta en el kardex y guarda los productos con su causa
  try { const w = await vnsFrame(), fe = r.fecha || fLoc(new Date()).slice(0, 10), hoy = fLoc(new Date()).slice(0, 7);
    const meses = [vnsMes(fe, -1), fe.slice(0, 7), vnsMes(fe, 1)].filter(m => m <= hoy);
    let { filas, meses: ms, corte } = await w.kardexBuscarDoc(r.bol, meses); filas = filas.filter(x => x.q > 0 || /VENTA/.test(x.tipo || "")); let aviso = "";
    if (!filas.length) { const nro = (/(\d+)\s*$/.exec(String(r.bol || "")) || [])[1];   // respaldo: solo el número, vendido en esa sucursal
      if (nro) { const o = await w.kardexBuscarDoc(nro, meses); const vt = o.filas.filter(x => /VENTA/.test(x.tipo || "")); filas = vt.filter(x => x.alm === r.suc); if (!filas.length) filas = vt; if (filas.length) aviso = `se encontró solo por el número (documento ${filas[0].doc} en ${corto(filas[0].alm || "")})`; } }
    const items = []; for (const x of filas) { const it = { cod: x.cod, n: x.n || prodCat(x.cod)?.n || "", alm: x.alm, fecha: x.fecha, q: x.q, doc: x.doc, sec: String(x.inv || ""), nk: x.nk || "" };
      try { Object.assign(it, await vnsCausa(w, r.suc, it, r.fecha)); const pr = (r.items || []).find(y => y.cod === it.cod && y.causaM); if (pr) it.causaM = pr.causaM; } catch (e) { if (vnsCuota(e)) throw e; it.causa = "otro"; it.det = "no se pudo estudiar: " + (e.message || e); } items.push(it); }
    for (const y of r.items || []) if (y.manual && !items.some(z => z.cod === y.cod)) items.push(y);
    await setDoc(doc(db, "notas_venta", r.id), { estado: items.length ? "ok" : "nohay", items, ver: 3, sec: [...new Set(items.map(y => y.sec).filter(Boolean))].join(", "), aviso, mesesB: (ms || []).join(", "), corte: corte || "", buscado: new Date().toISOString() }, { merge: true });
  } catch (e) { const cuota = vnsCuota(e); if (cuota) S.vns.alto = true;   // sin lecturas: no se sigue intentando en esta página y la nota queda como estaba
    const estado = cuota && ["ok", "nohay"].includes(r.estado) ? r.estado : "error";
    await setDoc(doc(db, "notas_venta", r.id), estado === "error" ? { estado, err: cuota ? "se llegó al límite de lecturas de hoy; se buscará sola mañana" : String(e.message || e) } : { estado }, { merge: true }).catch(() => {}); } }
const vnsNum = t => { const m = /(\d+)\D*$/.exec(String(t || "")); return m ? +m[1] : null; };
// SEGUIMIENTO: los números de nota de venta que faltan entre el primero y el último registrado de la sucursal
function vnsHuecos(l) { const n = [...new Set(l.map(r => vnsNum(r.nv)).filter(v => v != null))].sort((a, b) => a - b), f = [];
  for (let i = 1; i < n.length; i++) if (n[i] - n[i - 1] > 1 && n[i] - n[i - 1] <= 60) for (let k = n[i - 1] + 1; k < n[i]; k++) f.push(k); return { n, f }; }
const vnsCausaDe = it => it.causaM || it.causa || "otro", vnsCausaTxt = k => (VNS_CAUSAS[k] || VNS_CAUSAS.otro).join(" ");
function vnsPeriodo() { const de = $("vnsDe").value, ha = $("vnsHa").value; return (S.vns.l || []).filter(r => (!de || (r.fecha || "") >= de) && (!ha || (r.fecha || "") <= ha)); }
function pintarVns() {
  if (S.vista !== "vVns") return; escucharVns(); cargarPedidos().catch(() => {}); if (!S.catalogo.length) cargarCatalogo();
  if (!$("vnsSuc").options.length) { const mi = S.perfil?.farmacia, l = FARMACIAS.filter(f => /^ALMACEN /.test(f) && (!mi || mi === "DROGUERIA FS" || S.perfil?.rol === "admin" || f === mi));
    $("vnsSuc").innerHTML = '<option value="">Elija la sucursal…</option>' + l.map(f => `<option value="${esc(f)}">${esc(corto(f))}</option>`).join(""); if (l.length === 1) $("vnsSuc").value = l[0]; }
  if (!$("vnsFe").value) $("vnsFe").value = fLoc(new Date()).slice(0, 10);
  $("vnsModo").querySelectorAll("[data-vnsm]").forEach(b => b.classList.toggle("act", b.dataset.vnsm === S.vns.modo));
  $("vnsReg").hidden = S.vns.modo !== "reg"; $("vnsCon").hidden = S.vns.modo !== "con"; $("vnsTabla").closest("section").hidden = S.vns.modo === "cor";
  if (!S.vns.l) { $("vnsTabla").innerHTML = '<tbody><tr class="vacia"><td>Cargando…</td></tr></tbody>'; return; }
  if (S.vns.modo === "con") return vnsPintarCons();
  if (S.vns.modo === "cor") return vnsPintarCor();
  const f = $("vnsSuc").value, l = vnsPeriodo().filter(r => r.suc === f).sort((a, b) => (vnsNum(b.nv) ?? 0) - (vnsNum(a.nv) ?? 0) || String(b.creado).localeCompare(String(a.creado)));
  if (!f) { $("vnsSeg").innerHTML = ""; $("vnsTabla").innerHTML = '<tbody><tr class="vacia"><td>Elija la sucursal para registrar y ver sus notas de venta.</td></tr></tbody>'; return; }
  const h = vnsHuecos((S.vns.l || []).filter(r => r.suc === f));
  $("vnsSeg").innerHTML = h.n.length ? `<b>Seguimiento de ${esc(corto(f))}:</b> ${nf(h.n.length)} notas de venta registradas, de la N° ${h.n[0]} a la N° ${h.n[h.n.length - 1]}. ` +
    (h.f.length ? `<span class="rojo-t">⚠️ Faltan registrar ${nf(h.f.length)}: ${h.f.slice(0, 40).join(", ")}${h.f.length > 40 ? "…" : ""}</span>` : '<span class="verde-t">✓ el correlativo está completo.</span>') : "";
  $("vnsTabla").innerHTML = `<thead><tr><th>N° nota de venta</th><th>N° boleta</th><th>Fecha</th><th>Productos (del kardex)</th><th>¿Por qué no tenía?</th><th>Comentario</th><th></th></tr></thead><tbody>` +
    (l.length ? l.map(r => vnsAnul(r) ? `<tr data-vns="${esc(r.id)}" class="vns-anul"><td><b>${esc(r.nv)}</b><br><small class="muted">${esc(r.por || "")}</small></td><td><b>${esc(r.bol)}</b></td><td>${esc((r.fecha || "").split("-").reverse().join("/"))}</td>
      <td colspan="2"><b>🚫 Nota de venta ANULADA</b> <small>(no se busca en el kardex ni cuenta como venta sin stock)</small>${/^ANULAD/i.test(String(r.bol || "").trim()) ? "" : `<br><button type="button" class="btn-link" data-vanul="0">↩ quitar «anulada»</button>`}</td>
      <td><textarea data-vco rows="2">${esc(r.com || "")}</textarea></td><td><button type="button" class="ab-x" data-vdel title="Quitar">✕</button></td></tr>` : `<tr data-vns="${esc(r.id)}"><td><b>${esc(r.nv)}</b><br><small class="muted">${esc(r.por || "")}</small></td><td>${esc(r.bol)}${r.sec ? `<br><small class="muted" title="Secuencia del movimiento en el kardex">Sec. ${esc(r.sec)}</small>` : ""}</td><td>${esc((r.fecha || "").split("-").reverse().join("/"))}</td>
      <td>${r.estado === "ok" ? (r.items || []).map(it => `<div class="vns-it"><b>${esc(it.n || it.cod)}</b> <small class="muted">${esc(it.cod)} · ${nf(it.q)} u · salió de ${esc(corto(it.alm || ""))} · ${esc(String(it.fecha || "").slice(0, 16))}${it.manual ? " · ✍️ agregado a mano" : ""}</small></div>`).join("") + (r.aviso ? `<small class="muted">🔎 ${esc(r.aviso)}</small>` : "")
        : r.estado === "nohay" ? `<span class="rojo-t">🔎 No se encontró esa boleta en el kardex</span> <small class="muted">(se buscó por serie y también solo por el número${r.mesesB ? " · meses " + esc(r.mesesB) : ""}${r.corte ? " · el kardex guardado llega hasta el " + esc(r.corte.slice(0, 16)) : ""})</small><details class="vns-man"><summary class="btn-link">✍️ agregar el producto a mano</summary><input data-vmc placeholder="código" size="7"> <input data-vmq type="number" min="0" step="any" placeholder="cant." style="width:70px"> <button type="button" class="btn-link" data-vman>+ agregar y estudiar</button></details>` : r.estado === "error" ? `<span class="rojo-t">Error: ${esc(r.err || "")}</span>` : '<span class="muted">buscando en el kardex…</span>'}
        ${r.estado !== "ok" || !r.items?.length ? `<br><button type="button" class="btn-link" data-vre>↻ volver a buscar</button>` : ""} <button type="button" class="btn-link rojo-t" data-vanul="1">🚫 marcar anulada</button></td>
      <td>${(r.items || []).map((it, i) => `<div class="vns-it"><select data-vca="${i}">${Object.entries(VNS_CAUSAS).filter(([k]) => k !== "nohay").map(([k, [ic, t]]) => `<option value="${k}"${vnsCausaDe(it) === k ? " selected" : ""}>${ic} ${esc(t)}${it.causa === k ? " (sistema)" : ""}</option>`).join("")}</select><br><small class="muted">${esc(it.det || "")}</small></div>`).join("") || (r.estado === "nohay" ? vnsCausaTxt("nohay") : "")}</td>
      <td><textarea data-vco rows="2">${esc(r.com || "")}</textarea></td><td><button type="button" class="ab-x" data-vdel title="Quitar">✕</button></td></tr>`).join("")
      : '<tr class="vacia"><td colspan="7">Todavía no hay notas de venta de esta sucursal en estas fechas.</td></tr>') + "</tbody>"; }
// CORRELATIVO DE TODAS LAS SUCURSALES: cuadrícula de números; verde = registrada, rojo = falta, gris = anulada
function vnsPintarCor() { const sucs = [...new Set((S.vns.l || []).map(r => r.suc))].sort(); let tf = 0;
  const bl = sucs.map(f => { const l = (S.vns.l || []).filter(r => r.suc === f), M = new Map(); for (const r of l) { const n = vnsNum(r.nv); if (n != null) M.set(n, r); }
    const n = [...M.keys()].sort((a, b) => a - b); if (!n.length) return "";
    const tramos = []; let a = n[0], z = n[0]; for (const v of n.slice(1)) { if (v - z > 60) { tramos.push([a, z]); a = v; } z = v; } tramos.push([a, z]);
    let falt = 0; const cel = tramos.map(([a, z]) => { let s = ""; for (let k = a; k <= z; k++) { const r = M.get(k);
        if (!r) falt++; s += `<span class="vc ${!r ? "f" : vnsAnul(r) ? "a" : ""}" title="${r ? `N° ${esc(r.nv)} · boleta ${esc(r.bol)}${vnsAnul(r) ? " · ANULADA" : ""} · ${esc((r.fecha || "").split("-").reverse().join("/"))}` : `N° ${k}: FALTA REGISTRAR`}">${k}</span>`; } return s; }).join('<span class="vc-sep">…</span>');
    tf += falt;
    return `<div class="vc-suc"><h3>${esc(corto(f))} <small>${nf(M.size)} registradas · ${falt ? `<span class="rojo-t">faltan ${nf(falt)}</span>` : '<span class="verde-t">completo ✓</span>'}</small></h3><div class="vc-grid">${cel}</div></div>`; }).join("");
  $("vnsRes").innerHTML = ""; $("vnsTabla").innerHTML = "";
  $("vnsSeg").innerHTML = sucs.length ? `<p class="vc-ley"><span class="vc">1</span> registrada <span class="vc f">2</span> falta registrar <span class="vc a">3</span> anulada · <b>${tf ? `<span class="rojo-t">En total faltan ${nf(tf)}</span>` : '<span class="verde-t">Todas las sucursales completas</span>'}</b></p>${bl}` : "Todavía no hay notas de venta."; }
function vnsPintarCons() { const lA = vnsPeriodo(), l = lA.filter(r => !vnsAnul(r)), its = l.flatMap(r => r.estado === "nohay" ? [{ r, it: { causa: "nohay" } }] : (r.items || []).map(it => ({ r, it }))), cu = k => its.filter(x => vnsCausaDe(x.it) === k).length;
  $("vnsRes").innerHTML = [[nf(l.length), "notas de venta"], ...(lA.length > l.length ? [[nf(lA.length - l.length), "🚫 anuladas (no cuentan)"]] : []), ...Object.keys(VNS_CAUSAS).map(k => [nf(cu(k)), VNS_CAUSAS[k].join(" ")])].filter(([n], i) => i === 0 || n !== "0").map(([b, t]) => `<div class="card ent-card"><b>${b}</b><small>${esc(t)}</small></div>`).join("");
  const sucs = [...new Set(l.map(r => r.suc))].sort(), ks = Object.keys(VNS_CAUSAS).filter(k => cu(k));
  $("vnsTabla").innerHTML = `<thead><tr><th>Sucursal</th><th class="der">Notas de venta</th><th>Seguimiento</th>${ks.map(k => `<th class="der" title="${esc(VNS_CAUSAS[k][1])}">${VNS_CAUSAS[k][0]}<br><small>${esc(VNS_CAUSAS[k][1])}</small></th>`).join("")}</tr></thead><tbody>` +
    (sucs.length ? sucs.map(f => { const lf = l.filter(r => r.suc === f), h = vnsHuecos((S.vns.l || []).filter(r => r.suc === f)), x = its.filter(z => z.r.suc === f);
      return `<tr><td><b>${esc(corto(f))}</b></td><td class="der">${nf(lf.length)}</td><td>${h.f.length ? `<span class="rojo-t">faltan ${nf(h.f.length)}</span>` : '<span class="verde-t">completo</span>'}</td>${ks.map(k => `<td class="der">${nf(x.filter(z => vnsCausaDe(z.it) === k).length) || ""}</td>`).join("")}</tr>`; }).join("")
      : `<tr class="vacia"><td colspan="${3 + ks.length}">No hay notas de venta en estas fechas.</td></tr>`) + "</tbody>";
  const top = new Map(); for (const { r, it } of its) if (it.cod) { const k = it.cod, t = top.get(k) || top.set(k, { n: it.n, c: k, nv: 0, q: 0, sucs: new Set(), ca: new Map() }).get(k); t.nv++; t.q += +it.q || 0; t.sucs.add(corto(r.suc)); const c = vnsCausaDe(it); t.ca.set(c, (t.ca.get(c) || 0) + 1); }
  $("vnsSeg").innerHTML = top.size ? `<b>Productos que más se vendieron sin tener stock:</b><ul class="vns-top">${[...top.values()].sort((a, b) => b.nv - a.nv || b.q - a.q).slice(0, 15).map(t => `<li><b>${esc(t.n || t.c)}</b> <small class="muted">${esc(t.c)}</small> · ${nf(t.nv)} nota${t.nv > 1 ? "s" : ""} · ${nf(Math.round(t.q * 10) / 10)} u · ${esc([...t.sucs].join(", "))} · ${[...t.ca].map(([c, n]) => `${VNS_CAUSAS[c]?.[0] || ""}${n}`).join(" ")}</li>`).join("")}</ul>` : ""; }
$("vnsModo").addEventListener("click", e => { const b = e.target.closest("[data-vnsm]"); if (b) { S.vns.modo = b.dataset.vnsm; pintarVns(); } });
["vnsSuc", "vnsDe", "vnsHa"].forEach(id => $(id).addEventListener("change", pintarVns));
$("vnsAdd").addEventListener("click", async () => { const suc = $("vnsSuc").value, nv = $("vnsNv").value.trim(), anu = $("vnsAnu").checked || /^ANULAD/i.test($("vnsBol").value.trim()), bol = anu ? "ANULADO" : $("vnsBol").value.trim().toUpperCase(), fecha = $("vnsFe").value;
  if (!suc) return toast("Elija la sucursal."); if (!nv || !bol) return toast("Escriba el N° de la nota de venta y el N° de la boleta (o marque «Anulada»).");
  if ((S.vns.l || []).some(r => r.suc === suc && String(r.nv).trim() === nv)) return toast(`La nota de venta ${nv} de ${corto(suc)} ya está registrada.`);
  const ref = doc(collection(db, "notas_venta")), r = { suc, nv, bol, fecha, com: $("vnsCom").value.trim(), por: S.perfil?.nombre || S.perfil?.usuario || "", porUid: S.perfil?.uid || "", creado: new Date().toISOString(), estado: anu ? "anulado" : "buscando", items: [] };
  try { await setDoc(ref, r); $("vnsNv").value = ""; $("vnsBol").value = ""; $("vnsCom").value = ""; $("vnsAnu").checked = false; $("vnsBol").disabled = false; $("vnsNv").focus();
    if (anu) toast("Registrada como ANULADA."); else { toast("Registrada. Buscando la boleta en el kardex…"); vnsBuscar({ ...r, id: ref.id }); } } catch (e) { avisar(e); } });
$("vnsAnu").addEventListener("change", e => { $("vnsBol").disabled = e.target.checked; if (e.target.checked) $("vnsBol").value = "ANULADO"; else if (/^ANULAD/i.test($("vnsBol").value)) $("vnsBol").value = ""; });
$("vnsTabla").addEventListener("click", async e => { const tr = e.target.closest("[data-vns]"); if (!tr) return; const r = (S.vns.l || []).find(x => x.id === tr.dataset.vns); if (!r) return;
  const an = e.target.closest("[data-vanul]");
  if (an) { if (an.dataset.vanul === "1") { if (!confirm(`¿Marcar la nota de venta ${r.nv} como ANULADA?`)) return; setDoc(doc(db, "notas_venta", r.id), { estado: "anulado", items: [], anuladaPor: S.perfil?.nombre || S.perfil?.usuario || "", anuladaF: new Date().toISOString() }, { merge: true }).catch(avisar); }
    else { await setDoc(doc(db, "notas_venta", r.id), { estado: "buscando" }, { merge: true }).catch(avisar); vnsBuscar({ ...r, estado: "buscando" }); } return; }
  if (e.target.closest("[data-vre]")) { await setDoc(doc(db, "notas_venta", r.id), { estado: "buscando" }, { merge: true }).catch(avisar); vnsBuscar(r); }
  if (e.target.closest("[data-vman]")) { const c = tr.querySelector("[data-vmc]").value.trim(), q = +tr.querySelector("[data-vmq]").value || 1, p = prodCat(c);
    if (!c) return toast("Escriba el código del producto."); if (!p?.n && !S.karProd?.[c]) return toast("Ese código no está en el catálogo.");
    try { const w = await vnsFrame(), it = { cod: c, n: p?.n || S.karProd?.[c]?.[0] || "", alm: r.suc, fecha: (r.fecha || fLoc(new Date()).slice(0, 10)) + " 23:59:59", q, doc: r.bol, manual: true };
      Object.assign(it, await vnsCausa(w, r.suc, it, r.fecha)); await setDoc(doc(db, "notas_venta", r.id), { estado: "ok", items: [...(r.items || []), it], ver: 3 }, { merge: true }); } catch (er) { avisar(er); } }
  if (e.target.closest("[data-vdel]") && confirm(`¿Quitar la nota de venta ${r.nv} (boleta ${r.bol})?`)) deleteDoc(doc(db, "notas_venta", r.id)).catch(avisar); });
$("vnsTabla").addEventListener("change", e => { const tr = e.target.closest("[data-vns]"); if (!tr) return; const r = (S.vns.l || []).find(x => x.id === tr.dataset.vns); if (!r) return;
  if (e.target.matches("[data-vca]")) { const items = (r.items || []).map((it, i) => i === +e.target.dataset.vca ? { ...it, causaM: e.target.value === it.causa ? "" : e.target.value } : it); setDoc(doc(db, "notas_venta", r.id), { items }, { merge: true }).catch(avisar); }
  if (e.target.matches("[data-vco]")) setDoc(doc(db, "notas_venta", r.id), { com: e.target.value.trim() }, { merge: true }).catch(avisar); });
// Enter / flechas para pasar de una casilla a otra al registrar (Enter en la última = Registrar)
$("vnsReg").addEventListener("keydown", e => { const l = ["vnsSuc", "vnsNv", "vnsBol", "vnsFe", "vnsCom"].map(id => $(id)), i = l.indexOf(e.target); if (i < 0) return;
  const t = e.target, txt = t.tagName === "INPUT" && t.type !== "date", ini = txt && t.selectionStart === 0 && t.selectionEnd === 0, fin = txt && t.selectionStart === t.value.length;
  let k = 0; if (e.key === "Enter") k = 1; else if (e.key === "ArrowRight" && (fin || !txt && t.tagName !== "SELECT" && t.type !== "date")) k = 1; else if (e.key === "ArrowLeft" && (ini || !txt && t.tagName !== "SELECT" && t.type !== "date")) k = -1;
  if (!k) return; e.preventDefault(); if (k === 1 && i === l.length - 1) return $("vnsAdd").click(); const n = l[Math.max(0, i + k)]; n.focus(); n.select?.(); });
$("vnsXls").addEventListener("click", () => { const l = vnsPeriodo(); if (!l.length) return toast("No hay notas de venta en estas fechas.");
  excelDe(l.flatMap(r => (r.items?.length ? r.items : [{}]).map(it => ({ Sucursal: corto(r.suc), "N° nota de venta": r.nv, "N° boleta": r.bol, "Secuencia (kardex)": it.sec || r.sec || "", Fecha: r.fecha, "Código": it.cod || "", Producto: it.n || "", Cantidad: it.q ?? "", "Salió de": it.alm ? corto(it.alm) : "",
    "¿Por qué no tenía?": vnsAnul(r) ? "ANULADA" : r.estado === "nohay" ? VNS_CAUSAS.nohay[1] : it.cod ? VNS_CAUSAS[vnsCausaDe(it)]?.[1] || "" : "", "Detalle": it.det || "", Comentario: r.com || "", "Registró": r.por || "" }))), "Notas de venta", "ventas_sucursales"); });
// para Daniel Abastecimiento: lo vendido con nota de venta en los últimos 90 días, por sucursal|producto
function vnsDemanda(f) { const d = fLoc(new Date(Date.now() - 90 * 864e5)).slice(0, 10), m = new Map();
  for (const r of S.vns.l || []) if (r.suc === f && (r.fecha || "") >= d && !vnsAnul(r)) for (const it of r.items || []) { const x = m.get(it.cod) || m.set(it.cod, { n: 0, q: 0, ca: new Map() }).get(it.cod); x.n++; x.q += +it.q || 0; const c = vnsCausaDe(it); x.ca.set(c, (x.ca.get(c) || 0) + 1); }
  return m; }
/* ===================== LOTES Y VENCIMIENTOS =====================
   El reporte «Stock Productos por Laboratorio Lotes» (Código, Descripción, C-Lab, C-Lote, F-Vencimiento, Stk-E, Stk-F) se guarda en
   proy_config/lotes = { archivo, subido, porNombre, filas: JSON [[código, nombre, laboratorio, lote, "AAAA-MM-DD", stkE, stkF], …] }. */
S.lot = null;
function escucharLot() { if (S.lotSub) return; S.lotSub = true;
  S.subs.push(onSnapshot(doc(db, "proy_config", "lotes"), d => { const x = d.exists() ? d.data() : null;
    S.lot = x ? { archivo: x.archivo, subido: x.subido, porNombre: x.porNombre, filas: JSON.parse(x.filas || "[]") } : { filas: [] }; if (S.vista === "vLot") pintarLot(); }, () => { S.lot = { filas: [] }; }));
  S.subs.push(() => { S.lotSub = false; S.lot = null; }); }
async function leerLotes(a) {
  XLSX ??= await import("https://cdn.jsdelivr.net/npm/xlsx@0.18.5/+esm");
  const wb = XLSX.read(await a.arrayBuffer()), f = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: "", raw: true });
  const iC = f.findIndex(r => r.some(v => /^C-Lote$/i.test(String(v).trim()))); if (iC < 0) throw new Error("no es el reporte de lotes (falta la columna C-Lote)");
  const cab = f[iC].map(v => String(v).trim().toLowerCase()), col = n => cab.indexOf(n);
  const C = { c: col("código") >= 0 ? col("código") : col("codigo"), n: col("descripción") >= 0 ? col("descripción") : col("descripcion"), lote: col("c-lote"), fv: col("f-vencimiento"), e: col("stk-e"), fr: col("stk-f") };
  const fecha = v => { if (typeof v === "number" && v > 0) { const d = new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 864e5); return d.toISOString().slice(0, 10); }
    const m = String(v).match(/(\d{1,2})\/(\d{1,2})\/(\d{2,4})/); return m ? `${m[3].length === 2 ? "20" + m[3] : m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}` : ""; };
  const out = []; let lab = "";
  for (const r of f.slice(iC + 1)) { const a0 = String(r[0] ?? "").trim();
    if (/^Laboratorio\s*:/i.test(a0)) { lab = a0.replace(/^Laboratorio\s*:\s*/i, "").trim(); continue; }
    const c = a0.replace(/\.0$/, ""); if (!/^\d+$/.test(c)) continue;
    out.push([c.padStart(5, "0"), String(r[C.n] ?? "").trim(), lab, String(r[C.lote] ?? "").trim(), fecha(r[C.fv]), +r[C.e] || 0, +r[C.fr] || 0]); }
  if (!out.length) throw new Error("no se encontraron productos");
  return out;
}
const ltDias = fv => fv ? Math.round((new Date(fv + "T12:00:00") - new Date(fLoc(new Date()).slice(0, 10) + "T12:00:00")) / 864e5) : null;
// AUXILIAR POR LABORATORIO (a mano): los del catálogo y del reporte de lotes; primero los que no tienen
function auxLabPintar() { if (!S.auxMap) { cargarAux().then(auxLabPintar); return; }
  const q = norm($("auxLabQ").value || ""), labs = [...new Set([...S.catalogo.map(p => String(p.ln || "").trim()), ...(S.lot?.filas || []).map(r => String(r[2] || "").trim())].filter(Boolean))];
  const n = l => { const k = norm(l).replace(/[^A-Z0-9]/g, ""); return S.auxMan?.[l] ?? S.auxLabN.get(k) ?? auxDe("", l) ?? 0; };
  const l = labs.filter(x => !q || norm(x).includes(q)).map(x => ({ x, a: n(x), man: S.auxMan?.[x] != null })).sort((a, b) => (!!a.a - !!b.a) || a.x.localeCompare(b.x, "es"));
  $("auxLabT").innerHTML = `<thead><tr><th>Laboratorio</th><th>Auxiliar</th><th></th></tr></thead><tbody>` + l.slice(0, 400).map(y => `<tr><td>${esc(y.x)}</td><td><select data-auxlab="${esc(y.x)}">${[0, 1, 2, 3, 4, 5, 6].map(v => `<option value="${v}"${+y.a === v ? " selected" : ""}>${v ? "Auxiliar " + v : "— sin auxiliar"}</option>`).join("")}</select></td><td class="muted">${y.man ? "puesto a mano" : y.a ? "" : "<b class='rojo-t'>falta</b>"}</td></tr>`).join("") + "</tbody>";
  $("auxLabRes").textContent = `· ${labs.filter(x => !n(x)).length} laboratorios sin auxiliar`; }
async function auxLabGuardar(lab, v) { S.auxMan = { ...(S.auxMan || {}) }; if (v > 0) S.auxMan[lab] = v; else S.auxMan[lab] = 0; auxIndexar();
  try { await setDoc(doc(db, "proy_config", "auxlab"), { lab: S.auxMan, actualizado: new Date().toISOString(), por: S.perfil?.nombre || S.perfil?.usuario || "" }); toast(`✓ ${lab}: ${v ? "Auxiliar " + v : "sin auxiliar"}`); }
  catch (e) { avisar(e); } auxLabPintar(); if (S.vista === "vLot") pintarLot(); }
$("auxLabBox").addEventListener("toggle", e => { if (e.target.open) auxLabPintar(); });
$("auxLabQ").addEventListener("input", () => auxLabPintar());
$("auxLabT").addEventListener("change", e => { const s = e.target.closest("[data-auxlab]"); if (s) auxLabGuardar(s.dataset.auxlab, +s.value); });
const ltFilas = () => (S.lot?.filas || []).map(([c, n, lab, lote, fv, e, fr]) => ({ c, n, lab, lote, fv, e, fr, a: auxDe(c, lab) || 0, d: ltDias(fv), cj: canjeLote(c, fv) }))
  .sort((x, y) => (x.a || 99) - (y.a || 99) || x.lab.localeCompare(y.lab, "es") || x.n.localeCompare(y.n, "es") || (x.fv || "9").localeCompare(y.fv || "9"));
function ltFiltradas() { const au = $("ltAux").value, lab = $("ltLab").value, ven = $("ltVen").value, q = norm($("ltQ").value).trim();
  return ltFilas().filter(x => (au === "" || String(x.a) === au) && (!lab || x.lab === lab) && (!ven || (ven === "-1" ? x.d != null && x.d < 0 : x.d != null && x.d <= +ven)) && (!q || norm(`${x.c} ${x.n} ${x.lote}`).includes(q)) && (!$("ltCj").value || ($("ltCj").value === "ahora" ? ["ya", "ult"].includes(x.cj.k) : x.cj.k === $("ltCj").value))); }
function ltExcel(l) {
  const fila = x => ({ "Código": x.c, Medicamento: x.n, Laboratorio: x.lab, Lote: x.lote, Vencimiento: x.fv ? x.fv.split("-").reverse().join("/") : "", "Vence en (días)": x.d ?? "", "Stock E": x.e, "Stock F": x.fr, Auxiliar: auxTxt(x.a), Canje: x.cj.tx, "Canjear hasta": x.cj.lim ? fDMY(x.cj.lim) : "", "Último recojo": x.cj.ult ? fDMY(x.cj.ult) : "" });
  const G = new Map(); for (const x of l) (G.get(x.a) || G.set(x.a, []).get(x.a)).push(x);
  excelHojas([["Todos", l.map(fila)], ...[...G.keys()].sort((a, b) => (a || 99) - (b || 99)).map(a => [auxTxt(a), G.get(a).map(fila)])], "lotes_por_auxiliar");
}
function pintarLot() {
  if (S.vista !== "vLot") return; escucharLot(); escucharCanje(); if (!S.auxMap) cargarAux();
  if (!S.lot) { $("ltTabla").innerHTML = '<tbody><tr class="vacia"><td>Leyendo…</td></tr></tbody>'; return; }
  const todas = ltFilas(), v = $("ltLab").value;
  $("ltLab").innerHTML = '<option value="">Todos</option>' + [...new Set(todas.map(x => x.lab))].sort().map(l => `<option ${l === v ? "selected" : ""}>${esc(l)}</option>`).join("");
  $("ltSub").innerHTML = S.lot.archivo ? `Reporte <b>${esc(S.lot.archivo)}</b> · subido el ${new Date(S.lot.subido).toLocaleString("es-PE", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" })}${S.lot.porNombre ? " por " + esc(S.lot.porNombre) : ""} · ${nf(todas.length)} lotes de ${nf(new Set(todas.map(x => x.c)).size)} productos. Al subir otro, se reemplaza.` : "Suba el reporte «Stock Productos por Laboratorio Lotes» (.XLS): se guarda y se descarga solo el Excel con una hoja por auxiliar.";
  const n = f => todas.filter(f).length;
  $("ltRes").innerHTML = [["Vencidos", n(x => x.d != null && x.d < 0), "rojo"], ["Vencen en 30 días o menos", n(x => x.d != null && x.d >= 0 && x.d <= 30), "rojo"], ["Vencen en 90 días o menos", n(x => x.d != null && x.d >= 0 && x.d <= 90), "amb"],
    ...[1, 2, 3, 4, 5, 6].map(a => [`Auxiliar ${a}`, n(x => x.a === a), ""])].map(([t, c, k]) => `<div class="card ent-card"><b>${nf(c)}</b><small>${k ? `<span class="chip ${k}">${t}</span>` : t}</small></div>`).join("");
  const l = ltFiltradas();
  $("ltTabla").innerHTML = `<thead><tr><th>Código</th><th>Medicamento</th><th>Laboratorio</th><th>Lote</th><th>Vencimiento</th><th class="der">Vence en</th><th class="der">Stock E</th><th class="der">Stock F</th><th>Auxiliar</th><th>Canje</th></tr></thead><tbody>` +
    (l.length ? l.slice(0, 3000).map(x => `<tr class="${x.d != null && x.d <= 30 ? "lt-rojo" : x.d != null && x.d <= 90 ? "lt-amb" : ""}"><td><code>${esc(x.c)}</code></td><td><a href="#" class="rp-fp" data-fichap="${esc(x.c)}"><b>${esc(x.n)}</b></a></td><td>${esc(x.lab)}</td><td><b>${esc(x.lote)}</b></td><td>${x.fv ? x.fv.split("-").reverse().join("/") : "–"}</td>
      <td class="der">${x.d == null ? "–" : x.d < 0 ? `<b class="rojo-t">vencido</b>` : `${nf(x.d)} d`}</td><td class="der">${nf(x.e)}</td><td class="der">${nf(x.fr)}</td><td>${x.a ? `<span class="chip azul">Aux. ${x.a}</span>` : '<span class="muted">sin auxiliar</span>'}</td><td class="lt-cj ${x.cj.k}">${x.cj.t}</td></tr>`).join("")
      : `<tr class="vacia"><td colspan="10">${todas.length ? "Nada con estos filtros." : "Todavía no se subió el reporte de lotes."}</td></tr>`) + "</tbody>";
}
$("ltF").addEventListener("change", async e => { const a = e.target.files[0]; e.target.value = ""; if (!a) return;
  try { await cargarAux(); const filas = await leerLotes(a);
    S.lot = { archivo: a.name, subido: new Date().toISOString(), porNombre: S.perfil?.nombre || S.perfil?.usuario || "", filas }; pintarLot();
    ltExcel(ltFilas());   // se descarga solo, con una hoja por auxiliar
    if (!S.prev) await setDoc(doc(db, "proy_config", "lotes"), { archivo: a.name, subido: S.lot.subido, porNombre: S.lot.porNombre, filas: JSON.stringify(filas) });
    toast(`Reporte de lotes guardado: ${nf(filas.length)} lotes`);
  } catch (x) { x?.code ? avisar(x) : toast(`«${a.name}»: ${x.message || x}`); } });
["ltAux", "ltLab", "ltVen", "ltCj"].forEach(id => $(id).addEventListener("change", pintarLot)); $("ltQ").addEventListener("input", pintarLot);
$("ltXls").addEventListener("click", () => { const l = ltFiltradas(); if (!l.length) return toast("No hay nada para descargar."); ltExcel(l); });
/* ===================== SEGUIMIENTO DE URGENCIAS =====================
   Cada pedido de urgencia (urgencias) contra los «CARGO ENVIO» de esa sucursal en el kardex guardado:
   lo enviado DESPUÉS del pedido (hasta el siguiente pedido del mismo producto en esa sucursal) ≥ lo pedido → Atendido;
   algo pero menos → Parcial (queda pendiente); nada → Falta atender. */
S.sg = { env: null, cargando: false };
{ const h = new Date(), iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; $("sgHa").value = iso(h); $("sgDe").value = iso(new Date(h - 30 * 864e5)); }
const fLoc = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}`;
const fCorta = t => t ? `${t.slice(8, 10)}/${t.slice(5, 7)}/${t.slice(2, 4)}` : "";
// ASIGNACIONES DE REPARTO (asignaciones/{id} = { suc, cod, nom, lab, q, fecha: "AAAA-MM-DD", nota, porNombre, porUid, creado }): se siguen como una urgencia
S.asig = null;
function escucharAsig() {
  if (S.asigSub) return; S.asigSub = true;
  S.subs.push(onSnapshot(collection(db, "asignaciones"), sn => { S.asig = sn.docs.map(d => ({ id: d.id, ...d.data() }));
    if (S.vista === "vSeg") pintarSeg(); else if (S.vista === "vRep") pintarRpCmp(); }, () => { S.asig = []; }));
  S.subs.push(() => { S.asigSub = false; S.asig = null; });
}
async function sgCargarEnvios() {
  if (S.sg.cargando) return; S.sg.cargando = true; $("sgEst").textContent = "Leyendo los envíos del kardex…";
  const fr = $("fichaFrame"); if (!fr.src) fr.src = "proyeccion.html?solo=ficha&v=" + VERSION_PROY;
  for (let i = 0; i < 240; i++) { let w = null; try { w = fr.contentWindow; } catch {} if (w?.kardexEnvios) break; await new Promise(r => setTimeout(r, 500)); }
  try { const w = fr.contentWindow, desde = new Date(new Date($("sgDe").value + "T00:00:00") - 120 * 864e5);   // 4 meses antes: para el último abastecimiento
    const r = await w.kardexEnvios(fLoc(desde).slice(0, 10), "", (n, t) => { $("sgEst").textContent = `Leyendo los envíos del kardex… ${Math.round(n / t * 100)} %`; });
    const m = new Map(); for (const e of r.envios) { const k = e.alm + "|" + e.cod; (m.get(k) || m.set(k, []).get(k)).push(e); }
    for (const l of m.values()) l.sort((a, b) => a.fecha.localeCompare(b.fecha));
    S.sg.env = m; S.sg.desdeEnv = fLoc(desde).slice(0, 10); S.sg.meses = r.meses; $("sgEst").textContent = "";
  } catch (e) { $("sgEst").textContent = "No se pudieron leer los envíos: " + (e.message || e); S.sg.env = new Map(); }
  S.sg.cargando = false; if (S.vista === "vSeg") pintarSeg(); else if (S.vista === "vRep") pintarRpCmp(); else if (S.vista === "vDab") pintarDab();
}
function sgFilas() {
  const de = $("sgDe").value, ha = $("sgHa").value, suc = $("sgSuc").value, q = norm($("sgQ").value).trim();
  const ori = $("sgOri").value;
  const asg = (S.asig || []).map(a => ({ id: a.id, asig: true, suc: a.suc, cod: a.cod, nom: a.nom || prodCat(a.cod)?.n || "", lab: a.lab || prodCat(a.cod)?.ln || "", q: +a.q || 1,
    f: new Date(a.fecha + "T00:00:00"), quien: a.porNombre || "", mot: a.nota || "" }));
  const todos = [...(S.ped?.datos || []).filter(d => d.f && d.suc && d.cod), ...asg].sort((a, b) => a.f - b.f);
  const sig = new Map(), porClave = new Map(); for (const d of todos) { const k = d.suc + "|" + d.cod; (porClave.get(k) || porClave.set(k, []).get(k)).push(d); }
  const out = [];
  for (const d of todos) { const dia = fLoc(d.f).slice(0, 10); if ((de && dia < de) || (ha && dia > ha) || (suc && d.suc !== suc) || (ori === "urg" && d.asig) || (ori === "asig" && !d.asig)) continue;
    if (q && !norm(`${d.cod} ${nomProd(d)} ${d.lab || ""}`).includes(q)) continue;
    const k = d.suc + "|" + d.cod, lista = porClave.get(k), i = lista.indexOf(d), sigF = lista[i + 1] ? fLoc(lista[i + 1].f) : "9999", desdeF = fLoc(d.f);
    const env = (S.sg.env?.get(k) || []), dentro = env.filter(e => e.fecha >= desdeF && e.fecha < sigF), antes = env.filter(e => e.fecha < desdeF);
    const enviado = Math.round(dentro.reduce((a, e) => a + e.q, 0) * 1000) / 1000, pidio = +d.q || 1;
    const est = enviado >= pidio - 1e-6 ? "ok" : enviado > 0 ? "parcial" : "falta";
    // las veces que esa sucursal pidió el mismo producto (en las fechas elegidas)
    const veces = lista.filter(x => { const di = fLoc(x.f).slice(0, 10); return (!de || di >= de) && (!ha || di <= ha) && !!x.asig === !!d.asig; });
    out.push({ d, dia, pidio, enviado, pend: Math.max(0, Math.round((pidio - enviado) * 1000) / 1000), dentro, ult: antes[antes.length - 1] || null, est,
      sinKar: S.sg.desdeEnv && dia < S.sg.desdeEnv, veces, ultimo: veces[veces.length - 1] === d }); }
  // «Solo el último pedido»: una fila por sucursal y producto (el más reciente)
  return (S.sg.soloUlt ? out.filter(x => x.ultimo) : out).reverse();
}
// partes: «falta atender» se divide en con stock en droguería (se puede atender ya) y sin stock (hay que comprar)
const sgDrog = c => S.drogStk ? +(S.drogStk[c]?.[0] || 0) : 0;
// stock de la sucursal que pidió hoy (último kardex); «sin stock» = menos de 1 (no tiene ni una caja entera)
const sgStkSuc = (c, f) => +(S.karStock?.[c]?.[f]?.[0] || 0);
// cuánto vendió la sucursal desde el día del pedido (de la ficha); null si todavía no se leyó
const sgVendio = (c, f, dia) => { let r = null; try { r = $("fichaFrame").contentWindow?.ventaDesde?.(c, f, dia); } catch {} return r; };
// lo que se le ATENDIÓ (le llegó algo: atendido o parcial) y desde el pedido no vendió nada
const sgSinSalida = x => { if (!(x.enviado > 0)) return false; const r = sgVendio(x.d.cod, x.d.suc, x.dia); return !!r && r.cubre && r.q != null && r.q <= 0; };
const sgPasaVer = (x, ver) => !ver || ver === "sinsal" ? (!ver || sgSinSalida(x)) : (ver === "falta_con" ? x.est === "falta" && sgDrog(x.d.cod) > 0
  : ver === "falta_con0" ? x.est === "falta" && sgDrog(x.d.cod) > 0 && sgStkSuc(x.d.cod, x.d.suc) < 1
  : ver === "falta_sin" ? x.est === "falta" && !(sgDrog(x.d.cod) > 0) : x.est === ver);
// última compra: fecha, cantidad y a quién (proveedor/distribuidor)
const sgUltComp = c => { const u = S.ultCompra?.[c]; if (!u) return null; return { f: String(u[0]).slice(0, 10), q: u[1], prov: provUlt(c, u) }; };
// OTRAS SUCURSALES con stock (último kardex) para trasladar cuando droguería no tiene: su stock y su venta
// (3 meses anteriores y el mes en curso, de la ficha); primero las que menos venden para lo que tienen
const MES_S = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
function sgOtrasTxt(c, pidio) {
  const st = S.karStock?.[c]; if (!st) return '<span class="muted">…</span>';
  let w = null; try { w = $("fichaFrame").contentWindow; } catch {}
  const l = Object.entries(st).filter(([f, a]) => /^ALMACEN /.test(f) && f !== pidio && +(a?.[0] || 0) >= 1).map(([f, a]) => {
    let r = null; try { r = w?.ventasRes?.(c, f); } catch {}
    const meses = r && !r.sin ? r.meses : null, act = r?.sem ? r.sem.reduce((x, y) => x + y, 0) : null, tot = meses ? meses.reduce((x, [, v]) => x + (v || 0), 0) + (act || 0) : null;
    return { f, st: +a[0], meses, act, mesAct: r?.act, tot };
  }).sort((a, b) => (a.tot ?? 1e9) / Math.max(a.st, .01) - (b.tot ?? 1e9) / Math.max(b.st, .01) || b.st - a.st).slice(0, 4);
  if (!l.length) return '<small class="muted">Ninguna sucursal tiene stock</small>';
  const n1 = v => v == null ? "–" : nf(Math.round(v * 10) / 10);
  return l.map(o => `<div class="sg-otra"><b>${esc(corto(o.f))}</b> stock <b>${n1(o.st)}</b>${o.meses ? `<small>${o.meses.map(([m, v]) => `${MES_S[+m.slice(5) - 1]} ${n1(v)}`).join(" · ")}${o.mesAct ? ` · <b>${MES_S[+o.mesAct.slice(5) - 1]} ${n1(o.act)}</b>` : ""}${o.tot === 0 ? " · sin movimiento" : ""}</small>` : ""}</div>`).join("");
}
// venta de la sucursal que pidió (de la ficha): los 3 meses anteriores y el mes en curso
function sgVentaSuc(c, f) {
  let r = null; try { r = $("fichaFrame").contentWindow?.ventasRes?.(c, f); } catch {}
  if (!r) return '<span class="muted">…</span>'; if (r.sin) return '<span class="muted">sin ventas</span>';
  const n1 = v => v == null ? "–" : nf(Math.round(v * 10) / 10), act = r.sem ? r.sem.reduce((a, b) => a + b, 0) : null;
  return r.meses.map(([m, v]) => `${MES_S[+m.slice(5) - 1]} <b>${n1(v)}</b>`).join("<br>") + (r.act ? `<br><span class="sg-act">${MES_S[+r.act.slice(5) - 1]} <b>${n1(act)}</b></span>` : "");
}
const SG_EST = { ok: ["🟢 Atendido", "verde"], parcial: ["🟡 Parcial · queda pendiente", "amb"], falta: ["🔴 Falta atender", "rojo"] };
function pintarSeg() {
  if (S.vista !== "vSeg") return;
  cargarPedidos(); cargarDrogStk(); escucharAsig(); cargarCatalogo(); rpPrepararVentas(); if (!S.sg.env && !S.sg.cargando) sgCargarEnvios();
  if (!$("sgASucs").innerHTML) $("sgASucs").innerHTML = '<span class="muted">Sucursales:</span> ' + FARMACIAS.filter(f => /^ALMACEN /.test(f)).map(f => `<label class="check"><input type="checkbox" value="${esc(f)}"> ${esc(corto(f))}</label>`).join(" ");
  if (!$("sgAF").value) $("sgAF").value = fLoc(new Date()).slice(0, 10);
  const sucs = [...new Set((S.ped?.datos || []).map(d => d.suc).filter(Boolean))].sort(); const v = $("sgSuc").value;
  $("sgSuc").innerHTML = `<option value="">Todas</option>` + sucs.map(f => `<option value="${esc(f)}" ${f === v ? "selected" : ""}>${esc(corto(f))}</option>`).join("");
  if (!S.ped) { $("sgTabla").innerHTML = '<tbody><tr class="vacia"><td>Leyendo los pedidos de urgencia…</td></tr></tbody>'; return; }
  if (!S.sg.env) { $("sgTabla").innerHTML = '<tbody><tr class="vacia"><td>Leyendo los envíos del kardex…</td></tr></tbody>'; return; }
  const todas = sgFilas(), ver = S.sg.ver || "", l = todas.filter(x => sgPasaVer(x, ver)), n = k => todas.filter(x => sgPasaVer(x, k)).length;
  $("sgRes").innerHTML = [["", "Todos", todas.length], ["falta_con", "🔴 Falta atender · CON stock en droguería", n("falta_con")], ["falta_con0", "🔥 Falta atender · CON stock en droguería y SIN stock en la sucursal", n("falta_con0")], ["falta_sin", "🔴 Falta atender · SIN stock en droguería", n("falta_sin")], ["parcial", SG_EST.parcial[0], n("parcial")], ["ok", SG_EST.ok[0], n("ok")], ["sinsal", "🧊 Se le atendió y no vendió nada desde el pedido", n("sinsal")]]
    .map(([k, t, c]) => `<button type="button" class="card ent-card${ver === k ? " act" : ""}" data-sgver="${k}"><b>${nf(c)}</b><small>${esc(t)}</small></button>`).join("");
  const nn = v => nf(Math.round(v * 100) / 100), sd = c => S.drogStk ? +(S.drogStk[c]?.[0] || 0) : null;
  $("sgTabla").innerHTML = `<thead><tr><th>Pedido</th><th>Suc.</th><th>Producto</th><th class="der">Pidió</th><th title="Último abastecimiento antes del pedido">Últ. abast.</th><th class="der" title="Stock de droguería (último kardex)">Drog.</th><th title="Última compra: fecha, cantidad y proveedor">Últ. compra</th><th class="der" title="Stock de la sucursal hoy (último kardex)">Stock suc.</th><th title="Lo que vendió la sucursal que pidió: los 3 meses anteriores y el mes en curso (en los que faltan atender)">Venta suc.</th><th title="Lo que le llegó después del pedido">Llegó</th><th class="der" title="Lo que vendió esa sucursal desde el día del pedido hasta el último kardex">Vendió desde el pedido</th><th class="der">Pend.</th><th>Estado</th><th title="Si droguería no tiene: otras sucursales con stock para trasladar, con su venta de los 3 meses anteriores y el mes en curso">Trasladar de otra sucursal</th></tr></thead><tbody>` +
    (l.length ? l.slice(0, 1500).map(x => { const d = x.d, s0 = sd(d.cod), sh = S.karStock?.[d.cod]?.[d.suc]?.[0];
      return `<tr><td class="f">${d.asig ? `<span class="chip azul">🚚 Asignado</span><br>reparto ${fCorta(fLoc(d.f))}${S.perfil?.rol === "admin" ? ` <button type="button" class="ab-x" data-sgdel="${esc(d.id)}" title="Quitar esta asignación">✕</button>` : ""}` : `<span class="chip amb">⚡ Urgencia</span><br>${d.f.toLocaleString("es-PE", { day: "2-digit", month: "2-digit", year: "2-digit", hour: "2-digit", minute: "2-digit" })}`}</td><td><b>${esc(corto(d.suc))}</b></td>
        <td class="p"><a href="#" class="rp-fp" data-fichap="${esc(d.cod)}" data-fichaf="${esc(d.suc)}"><b>${esc(nomProd(d))}</b></a><code>${esc(d.cod)}</code>${d.lab ? `<small class="pd-labp">${esc(d.lab)}</small>` : ""}${d.quien ? `<small class="pd-labp">${d.asig ? "asignó" : "pidió"}: ${esc(d.quien)}</small>` : ""}${x.veces.length > 1 ? `<small class="pd-rep" title="${esc(x.veces.map(v => v.f.toLocaleString("es-PE", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) + " · " + (v.q || 1)).join("\n"))}">🔁 ${d.asig ? "asignado" : "pedido"} ${x.veces.length} veces · ${esc(x.veces.map(v => fCorta(fLoc(v.f)) + " (" + (v.q || 1) + ")").join(", "))}</small>` : ""}${d.asig && d.mot ? `<small class="pd-labp">📝 ${esc(d.mot)}</small>` : ""}</td>
        <td class="der"><b>${nn(x.pidio)}</b></td><td>${x.ult ? `${fCorta(x.ult.fecha)} · <b>${nn(x.ult.q)}</b>` : x.sinKar ? '<span class="muted">sin kardex de esas fechas</span>' : '<span class="muted">–</span>'}</td>
        <td class="der">${s0 == null ? "…" : s0 > 0 ? `<b>${nn(s0)}</b>` : '<span class="rojo-t">0</span>'}</td><td>${(u => u ? `${fCorta(u.f)} · <b>${nn(u.q)}</b>${u.prov ? `<small class="pd-prov">${esc(u.prov)}</small>` : ""}` : '<span class="muted">–</span>')(sgUltComp(d.cod))}</td><td class="der">${sh == null ? '<span class="muted">–</span>' : nn(+sh)}</td><td class="sg-vta">${x.est === "falta" ? sgVentaSuc(d.cod, d.suc) : '<span class="muted">–</span>'}</td>
        <td>${x.dentro.length ? x.dentro.map(e => `${fCorta(e.fecha)} · <b>${nn(e.q)}</b>`).join("<br>") : '<span class="muted">nada</span>'}</td>
        <td class="der">${(r => !r ? '<span class="muted">…</span>' : !r.cubre ? '<span class="muted" title="El kardex guardado empieza después de esa fecha">sin datos</span>' : r.q > 0 ? `<b>${nn(r.q)}</b>` : '<b class="rojo-t">0</b><br><small class="rojo-t">sin salida</small>')(sgVendio(d.cod, d.suc, x.dia))}</td><td class="der ${x.pend > 0 ? "rojo-t" : ""}"><b>${x.pend > 0 ? nn(x.pend) : "–"}</b></td><td><span class="chip ${SG_EST[x.est][1]}">${SG_EST[x.est][0]}</span>${x.est !== "ok" && s0 > 0 ? '<br><small class="verde-t">hay stock en droguería para atender</small>' : ""}</td>
        <td class="sg-otras">${x.est !== "ok" && s0 != null && !(s0 > 0) ? sgOtrasTxt(d.cod, d.suc) : '<span class="muted">–</span>'}</td></tr>`; }).join("")
      : '<tr class="vacia"><td colspan="14">No hay pedidos con estos filtros.</td></tr>') + "</tbody>";
  const ms = S.sg.meses || [];
  $("sgNota").textContent = `Se cuenta lo que llegó a la sucursal (CARGO ENVIO) desde el pedido hasta el siguiente pedido del mismo producto. Kardex guardado de ${ms[0] || "?"} a ${ms[ms.length - 1] || "?"}: lo que llegó después del último kardex subido todavía no se ve.`;
}
// asignar reparto: un documento por sucursal elegida
$("sgAProd").addEventListener("input", e => { const t = e.target.value.trim(); if (t.length < 2 || /·/.test(t)) return;
  $("sgAList").innerHTML = buscarCat(t).map(p => `<option value="${esc(p.c + " · " + p.n)}">`).join(""); });
$("sgAOk").addEventListener("click", async () => {
  const t = $("sgAProd").value.trim(), c = (t.split("·")[0] || "").trim(), p = prodCat(c), q = Math.round(+$("sgAQ").value || 0), fe = $("sgAF").value;
  const sucs = [...$("sgASucs").querySelectorAll("input:checked")].map(i => i.value);
  if (!p) return toast("Elija el producto de la lista (código · nombre)."); if (!(q > 0)) return toast("Escriba la cantidad."); if (!fe) return toast("Ponga la fecha del reparto."); if (!sucs.length) return toast("Marque al menos una sucursal.");
  try { for (const f of sucs) await setDoc(doc(collection(db, "asignaciones")), { suc: f, cod: p.c, nom: p.n, lab: p.ln || "", q, fecha: fe, nota: $("sgANota").value.trim().slice(0, 120),
      porNombre: S.perfil?.nombre || S.perfil?.usuario || "", porUid: S.perfil?.uid || "", creado: new Date().toISOString() });
    toast(`Asignado: ${p.n} · ${q} a ${sucs.length} sucursal${sucs.length === 1 ? "" : "es"} para el ${fCorta(fe)}`);
    $("sgAProd").value = ""; $("sgAQ").value = ""; $("sgANota").value = ""; $("sgASucs").querySelectorAll("input:checked").forEach(i => i.checked = false);
  } catch (x) { avisar(x); } });
$("sgTabla").addEventListener("click", async e => { const b = e.target.closest("[data-sgdel]"); if (!b) return; if (!confirm("¿Quitar esta asignación de reparto?")) return;
  try { await deleteDoc(doc(db, "asignaciones", b.dataset.sgdel)); } catch (x) { avisar(x); } });
$("sgOri").addEventListener("change", pintarSeg);
$("sgRepL").addEventListener("click", e => { const b = e.target.closest("[data-sgrep]"); if (!b) return; S.sg.soloUlt = b.dataset.sgrep === "1";
  document.querySelectorAll("#sgRepL [data-sgrep]").forEach(x => x.classList.toggle("act", x === b)); pintarSeg(); });
$("sgRes").addEventListener("click", e => { const b = e.target.closest("[data-sgver]"); if (!b) return; S.sg.ver = b.dataset.sgver; pintarSeg(); });
["sgSuc", "sgHa"].forEach(id => $(id).addEventListener("change", pintarSeg));
$("sgDe").addEventListener("change", () => { if (S.sg.desdeEnv && new Date($("sgDe").value) - new Date(S.sg.desdeEnv) < 120 * 864e5 - 1) { S.sg.env = null; } pintarSeg(); });
$("sgQ").addEventListener("input", pintarSeg);
$("sgXls").addEventListener("click", () => { const ver = S.sg.ver || "", l = sgFilas().filter(x => sgPasaVer(x, ver)); if (!l.length) return toast("No hay nada para descargar.");
  const r2 = v => Math.round(v * 100) / 100;
  excelDe(l.map(x => ({ Origen: x.d.asig ? "Asignación de reparto" : "Urgencia", "Veces que lo pidió": x.veces.length, "Fechas en que lo pidió": x.veces.map(v => fCorta(fLoc(v.f)) + " (" + (v.q || 1) + ")").join(" · "), "Fecha del pedido": x.d.asig ? fLoc(x.d.f).slice(0, 10) : fLoc(x.d.f).slice(0, 16), Sucursal: corto(x.d.suc), "Código": x.d.cod, Producto: nomProd(x.d), Laboratorio: x.d.lab || "", Pidió: r2(x.pidio), "Quién pidió": x.d.quien || "",
    "Último abastecimiento": x.ult ? fCorta(x.ult.fecha) : "", "Cant. último abastecimiento": x.ult ? r2(x.ult.q) : "", "Stock droguería": S.drogStk ? r2(+(S.drogStk[x.d.cod]?.[0] || 0)) : "", "Última compra": sgUltComp(x.d.cod)?.f ? fCorta(sgUltComp(x.d.cod).f) : "", "Cant. última compra": sgUltComp(x.d.cod) ? r2(sgUltComp(x.d.cod).q) : "", "Proveedor última compra": sgUltComp(x.d.cod)?.prov || "",
    "Le llegó después": r2(x.enviado), "Vendió desde el pedido": (r => r?.cubre ? r2(r.q) : "")(sgVendio(x.d.cod, x.d.suc, x.dia)), "Fechas de lo que llegó": x.dentro.map(e => fCorta(e.fecha) + " (" + r2(e.q) + ")").join(" · "), Pendiente: r2(x.pend), Estado: SG_EST[x.est][0].replace(/^\S+ /, "") })),
    "Seguimiento", "seguimiento_urgencias"); });
const bloqueadosAhora = () => [...S.bloqueos.values()].filter(d => d.estado === "bloqueado");
$("aCsv").addEventListener("click", () => {
  const filas = bloqueadosAhora().filter(d => !S.af.farm || d.farmacia === S.af.farm);
  descargarExcel(filas, "bloqueos_" + (S.af.farm ? corto(S.af.farm) : "todas").replace(/\W+/g, "_").toLowerCase(), true);
});
// La sucursal solo exporta los productos bloqueados en su propia farmacia.
$("qXls").addEventListener("click", () => descargarExcel(bloqueadosAhora().filter(d => d.farmacia === miFarm()),
  "bloqueos_" + corto(miFarm()).replace(/\W+/g, "_").toLowerCase(), false));

/* ===================== productos agotados o de extrema urgencia (hoja del formulario en Google Drive) ===================== */
// La hoja (compartida con "cualquiera con el enlace") se lee directo desde el navegador y se vuelve a leer cada 2 minutos.
// El administrador ve un tablero (cifras, gráficos, top 5) y marca cada pedido; las sucursales ven tarjetas por estado.
const HOJA_PEDIDOS = "18-biRg4ySB4By1Q0mYLJT2On3XrYZV7BhdwUyiWlfvI";
S.ped = null; S.pdSuc = ""; S.pdQ = ""; S.pdDesde = ""; S.pdMostrar = 200; S.pdHasta = ""; S.pdTopN = 5; S.pdStk = ""; S.urgEst = new Map();
function leerCSV(t) {
  const filas = []; let f = [], c = "", q = false;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (q) { if (ch === '"') { if (t[i + 1] === '"') { c += '"'; i++; } else q = false; } else c += ch; }
    else if (ch === '"') q = true;
    else if (ch === ",") { f.push(c); c = ""; }
    else if (ch === "\n" || ch === "\r") { if (ch === "\r" && t[i + 1] === "\n") i++; f.push(c); filas.push(f); f = []; c = ""; }
    else c += ch;
  }
  if (c || f.length) { f.push(c); filas.push(f); }
  return filas.filter(r => r.some(x => x.trim()));
}
// qué sucursal es el texto que escribieron ("Huancas", "Sucursal Real", "Mcdo. Tambo"…)
const CLAVES_SUC = () => FARMACIAS.filter(f => /^ALMACEN /.test(f)).flatMap(f => {
  const ks = new Set([f, visible(f)].map(x => norm(x).replace(/^ALMACEN /, "").replace(/[^A-Z0-9]+/g, " ").trim()));
  if (/TAMBO/.test(f)) ks.add("TAMBO");
  ks.delete("SUCURSAL");   // "ALMACEN SUCURSAL" es Puno: la palabra "sucursal" sola no dice cuál es
  return [...ks].map(k => [k, f]);
}).sort((a, b) => (b[0].includes("TAMBO") - a[0].includes("TAMBO")) || b[0].length - a[0].length);
function sucDe(texto) {
  // "Almacén Sucursal" (o solo "Sucursal") es Puno; "Sucursal Real" es Real y "Sucursal Puno" es Puno
  if (/^(ALMACEN )?SUCURSAL$/.test(norm(texto).replace(/[^A-Z0-9]+/g, " ").trim())) return "ALMACEN SUCURSAL";
  const t = " " + norm(texto).replace(/[^A-Z0-9]+/g, " ").replace(/\b(SUCURSAL|ALMACEN|FARMACIA|BOTICA|SOCORRO)\b/g, " ").replace(/\s+/g, " ").trim() + " ";
  return (CLAVES_SUC().find(([k]) => t.includes(" " + k + " ")) || [])[1] || "";
}
const fechaDe = v => { // "27/10/2026 14:05:10" o "2026-10-27"
  const m = String(v || "").match(/(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2}))?/);
  if (m) return new Date(+m[3], +m[2] - 1, +m[1], +(m[4] || 0), +(m[5] || 0));
  const d = new Date(v); return isNaN(d) ? null : d;
};
// id estable de cada fila (para guardar lo que marca droguería): se calcula con el contenido de la fila
const idFila = x => { let h = 5381; for (const ch of x.join("\u0001")) h = ((h * 33) ^ ch.charCodeAt(0)) >>> 0; return "u" + h.toString(36) + "_" + x.length; };
// el código que escribieron, en el catálogo (también si le faltan los ceros de adelante)
const prodCat = c => { c = String(c || "").trim(); return c ? S.catIdx.get(c) || (/^\d+$/.test(c) ? S.catIdx.get(c.padStart(5, "0")) : null) : null; };
// pedidos de urgencia de los últimos N días (para que Atención y el módulo de cada sucursal los consideren)
window.urgenciasRecientes = async (dias = 14) => {
  // los pedidos están en la plataforma y llegan en vivo: basta con esperar la primera lectura
  try { await cargarPedidos(); } catch {}
  const desde = Date.now() - dias * 864e5;
  return (S.ped?.datos || []).filter(d => d.cod && d.suc && d.f && +d.f >= desde).map(d => ({ suc: d.suc, cod: String(d.cod), q: +d.q || 1, f: d.f.toISOString().slice(0, 10) }));
};
// ---------- HISTÓRICO: la hoja de Drive del formulario de Google. Solo se lee para importarla a la plataforma (botón del administrador) ----------
async function leerHojaPedidos() {
  {
    // dos lecturas de la misma hoja: gviz (al instante, pero deja VACÍAS las celdas con varios códigos «25843, 26456» porque toma
    // la columna como numérica) y la «publicada en la web» como CSV (trae todo tal cual, pero Google la actualiza cada ~5 minutos).
    // Se usa gviz y sus celdas vacías se completan con la publicada (misma marca temporal y sucursal).
    const pub = FORM_URGENCIA.csvPublicado ? fetch(FORM_URGENCIA.csvPublicado + (FORM_URGENCIA.csvPublicado.includes("?") ? "&" : "?") + "_=" + Date.now(), { cache: "no-store" }).then(x => x.ok ? x.text() : null).catch(() => null) : null;
    const r = await fetch(`https://docs.google.com/spreadsheets/d/${HOJA_PEDIDOS}/gviz/tq?tqx=out:csv&_=${Date.now()}`, { cache: "no-store" });
    if (!r.ok) throw new Error("HTTP " + r.status);
    const filas = leerCSV(await r.text());
    const tp = await pub;
    if (tp) { const pf = leerCSV(tp), clave = x => String(x[0] || "").trim() + "|" + String(x[1] || "").trim().toUpperCase(), m = new Map(pf.slice(1).map(x => [clave(x), x]));
      let n = 0; for (const x of filas.slice(1)) { const y = m.get(clave(x)); if (y) for (let i = 2; i < x.length; i++) if (!String(x[i] ?? "").trim() && String(y[i] ?? "").trim()) { x[i] = y[i]; n++; } }
      S.pedCompletadas = n; }
    const cab = (filas.shift() || []).map(x => x.trim());
    const col = (re, sin = []) => cab.findIndex((h, i) => re.test(norm(h)) && !sin.includes(i));
    const cS = col(/SUCURSAL|ALMACEN|FARMACIA|LOCAL|BOTICA/), cF = col(/MARCA TEMPORAL|FECHA|TIMESTAMP/);
    const cC = col(/COD/), cP = col(/PRODUCTO|MEDICAMENTO|DESCRIPCION|INSUMO/, [cC, cS, cF]), cQ = col(/CANTIDAD|CANT\b|UNIDADES/);
    const cM = col(/MOTIVO|OBSERV|COMENTARIO|DETALLE|URGENCIA/), cU = col(/RESPONSABLE|SOLICITA|QUIMICO|APELLIDO|CORREO|USUARIO|NOMBRE/, [cP, cC, cS]);
    // el producto: la columna de código/producto; si en esa fila está vacía, cualquier otra columna con texto
    // (la hoja junta respuestas de versiones anteriores del formulario). Varios códigos en una respuesta = varios productos.
    const fuera = [cS, cF, cU, cQ, cM], otras = cab.map((h, i) => i).filter(i => !fuera.includes(i) && !/CORREO|EMAIL/.test(norm(cab[i])));
    const orden = [cC, cP, ...otras].filter((i, j, a) => i >= 0 && a.indexOf(i) === j);
    const datos = filas.flatMap((x, k) => {
      const crudo = String(x[orden.find(i => String(x[i] || "").trim())] ?? "").trim();
      // pedidos desde la página: «21648 x3, 00052 x2» = código y cantidad
      const itRe = /^(\d{3,6})\s*[x×*]\s*(\d+(?:[.,]\d+)?)$/i, items = crudo.split(/[,;]/).map(t => t.trim()).filter(Boolean);
      const conQ = items.length && items.every(t => itRe.test(t) || /^\d{3,6}$/.test(t)) && items.some(t => itRe.test(t)) ? items.map(t => { const m = t.match(itRe); return m ? [m[1], parseFloat(m[2].replace(",", "."))] : [t, 0]; }) : null;
      const cods = conQ ? conQ.map(z => z[0]) : crudo.match(/\b\d{3,6}\b/g), partes = conQ ? cods : cods && cods.length && crudo.replace(/[\d\s,;\/.\-y]+/gi, "") === "" ? cods : [crudo];
      return partes.map(p => p.trim()).filter(p => p && !/^[-–.\s]*$/.test(p)).map((pz, j) => {
        const pc = prodCat(pz) || (cods?.length === 1 ? prodCat(cods[0]) : null);
        return { k: k + j / 100, x, id: idFila(x) + (partes.length > 1 ? "_" + j : ""), suc: cS >= 0 ? sucDe(x[cS]) : "", f: cF >= 0 ? fechaDe(x[cF]) : null,
          cod: pc?.c || (/^\d+$/.test(pz) ? pz : ""), nom: pc?.n || (/^\d+$/.test(pz) ? "" : pz), lab: pc?.ln || "",
          q: conQ?.[j]?.[1] || (cQ >= 0 ? parseFloat(String(x[cQ]).replace(",", ".")) || 0 : 0), mot: cM >= 0 ? x[cM].trim() : "", quien: cU >= 0 ? x[cU].trim() : "" };
      });
    });
    // cantidades guardadas desde la página (urgencia_cant/{sucursal__código__día})
    // y quién lo pidió (el formulario de Google no guarda el usuario): { q, por }
    if (!S.urgCant) { S.urgCant = new Map(); try { (await getDocs(collection(db, "urgencia_cant"))).docs.forEach(d => { const x = d.data(); S.urgCant.set(d.id, { q: +x.q || 0, por: x.porNombre || "" }); }); } catch {} }
    const iso = f => f ? new Date(f.getTime() - f.getTimezoneOffset() * 6e4).toISOString().slice(0, 10) : "";
    for (const d of datos) if (d.cod && d.suc && (!d.q || !d.quien)) { const u = S.urgCant.get(`${d.suc}__${d.cod}__${iso(d.f)}`) || S.urgCant.get(`${d.suc}__${d.cod}__${d.f?.toISOString().slice(0, 10)}`);
      if (u) { if (!d.q && u.q) d.q = u.q; if (!d.quien && u.por) d.quien = u.por; } }
    return { cab, cS, datos };
  }
}
// ---------- pedidos de urgencia: se guardan SOLO en la plataforma (urgencias/{id}), en vivo. Nada se borra ni se cambia. ----------
const URG_CAB = ["Fecha", "Sucursal", "Código", "Producto", "Cantidad", "Motivo", "Pidió", "Origen"];
function armarPed() {
  if (!S.pedDocs) { S.ped = null; return; }
  const datos = S.pedDocs.map(r => {
    const f0 = r.f ? new Date(r.f) : null, f = f0 && !isNaN(f0) ? f0 : null, pc = prodCat(r.cod);
    const d = { id: r.id, k: f ? +f : 0, suc: r.suc || "", f, cod: pc?.c || String(r.cod || "").trim(), nom: pc?.n || r.nom || "", lab: pc?.ln || "",
      q: +r.q || 0, mot: r.mot || "", quien: r.porNombre || "", origen: r.origen || "pagina" };
    d.x = [f ? f.toLocaleString("es-PE") : "", r.sucTexto || (d.suc ? corto(d.suc) : ""), d.cod, d.nom, d.q || "", d.mot, d.quien, d.origen === "hoja" ? "Hoja de Drive (importado)" : "Plataforma"];
    return d; }).filter(d => d.cod || d.nom);
  S.ped = { t: Date.now(), cab: URG_CAB, cS: 1, cF: 0, datos };
}
function cargarPedidos() {
  escucharUrg(); cargarDrogStk(); reintentarPend();
  if (S.pedSub) return S.pedListo;
  S.pedSub = true; S.pdCargando = true;
  S.pedListo = new Promise(listo => {
    const un = onSnapshot(collection(db, "urgencias"), sn => {
      S.pedDocs = sn.docs.map(d => ({ id: d.id, ...d.data() })); armarPed(); S.pdErr = ""; S.pdCargando = false; listo();
      if (S.vista === "vPed") pintarPedidos(); else if (S.vista === "vRep") pintarRpCmp(); else if (S.vista === "vSeg") pintarSeg();   // urgencias en «Notas y comentarios», en vivo
    }, e => {
      S.pdErr = "No se pudieron leer los pedidos de la plataforma. " + textoError(e); S.pdCargando = false; S.pedSub = false; listo();
      if (S.vista === "vPed") pintarPedidos();
    });
    S.subs.push(() => { un(); S.pedSub = false; S.pedDocs = null; S.ped = null; });
  });
  return S.pedListo;
}
// copia en ESTE equipo de lo que todavía no confirmó el servidor: no se pierde aunque se cierre la página o falle internet
const PEND_K = () => "urgPend_" + (S.perfil?.uid || "");
const leerPend = () => { try { return JSON.parse(localStorage.getItem(PEND_K()) || "[]"); } catch { return []; } };
const guardarPend = l => { try { l.length ? localStorage.setItem(PEND_K(), JSON.stringify(l)) : localStorage.removeItem(PEND_K()); } catch {} };
// escribe los pedidos y ESPERA la confirmación del servidor (máx. 25 s); si no la hay, lanza error
async function guardarUrg(regs, reintento) {
  let falta = regs;
  if (reintento) { falta = []; for (const r of regs) { const s = await getDoc(doc(db, "urgencias", r.id)); if (!s.exists()) falta.push(r); } }
  if (!falta.length) return;
  const bt = writeBatch(db);
  for (const r of falta) bt.set(doc(db, "urgencias", r.id), { ...r.data, creado: serverTimestamp() });
  let tope; const plazo = new Promise((_, no) => { tope = setTimeout(() => no({ code: "timeout" }), 25000); });
  try { await Promise.race([bt.commit(), plazo]); } finally { clearTimeout(tope); }
}
const errUrg = x => x?.code === "timeout" ? "El servidor no confirmó en 25 segundos (internet lento o sin conexión)." : textoError(x);
function pintarPend() {
  const el = $("pdPend"); if (!el) return; const l = leerPend();
  el.hidden = !l.length; if (!l.length) return;
  el.innerHTML = `⚠ <b>${l.length} producto${l.length === 1 ? "" : "s"} pedido${l.length === 1 ? "" : "s"} desde este equipo todavía NO se guardaron en la plataforma</b>
    (${l.slice(0, 8).map(r => esc(r.data.cod || r.data.nom)).join(", ")}${l.length > 8 ? "…" : ""}). Están a salvo en este equipo y se reintenta solo cada 30 segundos.
    ${S.pendErr ? `<br><small>Último error: ${esc(S.pendErr)}</small>` : ""} <button class="btn sm" type="button" id="pdPendBtn">Reintentar ahora</button>`;
}
async function reintentarPend(aviso) {
  // los que se están guardando ahora mismo desde la ventana de pedido no se tocan (evita escribirlos dos veces)
  if (S.pendCorre || !S.perfil || S.prev) return; const l = leerPend().filter(r => !S.urgVuelo?.has(r.id)); if (!l.length) return pintarPend();
  S.pendCorre = true;
  try { await guardarUrg(l, true); guardarPend(leerPend().filter(x => !l.some(r => r.id === x.id))); S.pendErr = "";
    toast(`✔ Se guardaron en la plataforma ${l.length} producto${l.length === 1 ? "" : "s"} que habían quedado pendientes.`); }
  catch (x) { S.pendErr = errUrg(x); if (aviso) alert("⚠ Todavía NO se pudo guardar.\n\n" + S.pendErr); }
  finally { S.pendCorre = false; pintarPend(); }
}
setInterval(() => { if (!document.hidden && navigator.onLine !== false) reintentarPend(); }, 30000);
window.addEventListener("online", () => reintentarPend());
document.addEventListener("click", e => { if (e.target.closest("#pdPendBtn")) reintentarPend(true); });
// importa la hoja de Drive (histórico del formulario de Google): lo que ya está en la plataforma no se repite.
// Conserva el mismo id de cada fila, así siguen valiendo los estados y notas que droguería ya marcó.
async function importarHoja() {
  if (!esAdmin() || S.prev) return;
  if (!confirm("Se copiarán a la plataforma TODOS los pedidos de la hoja de Drive del formulario de Google que todavía no estén aquí. ¿Continuar?")) return;
  const b = $("pdImp"); b.disabled = true; msg("pdImpMsg", "Leyendo la hoja de Drive…");
  try {
    await cargarPedidos(); if (!S.pedDocs) throw new Error("no se pudieron leer los pedidos de la plataforma");
    const hoja = await leerHojaPedidos();
    const clave = (suc, cod, nom, f) => [suc || "", cod || nom || "", f ? Math.floor(+new Date(f) / 60000) : ""].join("|");
    const ids = new Set(S.pedDocs.map(r => r.id)), claves = new Set(S.pedDocs.filter(r => r.origen === "hoja").map(r => clave(r.suc, r.cod, r.nom, r.f)));
    const nuevos = hoja.datos.filter(d => !ids.has(d.id) && !claves.has(clave(d.suc, d.cod, d.nom, d.f)));
    const llaves = hoja.cab.map((h, j, a) => { const k = (h || "").replace(/^_+|_+$/g, "") || "Columna " + (j + 1); return a.indexOf(h) === j ? k : k + " (" + (j + 1) + ")"; });
    let n = 0;
    for (let i = 0; i < nuevos.length; i += 100) {
      const bt = writeBatch(db);
      for (const d of nuevos.slice(i, i + 100)) bt.set(doc(db, "urgencias", d.id), { suc: d.suc || "", sucTexto: hoja.cS >= 0 ? String(d.x[hoja.cS] ?? "").trim() : "",
        cod: d.cod || "", nom: d.nom || "", q: +d.q || 0, mot: d.mot || "", porNombre: d.quien || "", porUid: S.perfil.uid, f: d.f ? d.f.toISOString() : "",
        origen: "hoja", fila: Object.fromEntries(llaves.map((k, j) => [k, String(d.x[j] ?? "")])), creado: serverTimestamp() });
      await bt.commit(); n += Math.min(100, nuevos.length - i);
      msg("pdImpMsg", `Importando… ${n} de ${nuevos.length}`);
    }
    msg("pdImpMsg", `✔ Importación terminada: ${n} pedido${n === 1 ? "" : "s"} nuevo${n === 1 ? "" : "s"} de la hoja (${hoja.datos.length - nuevos.length} ya estaban en la plataforma).`);
  } catch (x) { msg("pdImpMsg", "⚠ La importación NO terminó: " + (x?.code ? textoError(x) : x?.message || x) + " Lo ya importado quedó guardado; puede volver a pulsar «Importar» y seguirá donde se quedó.", true); }
  finally { b.disabled = false; }
}
// lo que marca droguería en cada pedido (urgencia_estado/{id}): viendo | atendido, con una nota
function escucharUrg() {
  if (S.urgSub) return; S.urgSub = true;
  const un = onSnapshot(collection(db, "urgencia_estado"), sn => { S.urgEst = new Map(sn.docs.map(d => [d.id, d.data()])); if (S.vista === "vPed") pintarPedidos(); },
    () => { S.urgSub = false; });
  S.subs.push(() => { un(); S.urgSub = false; });
}
// stock de droguería (red/stk_DROGUERIA FS, se publica con las listas) para el top 5 del administrador
const drogDeKardex = () => { const o = {}; for (const [c, a] of Object.entries(S.karStock || {})) { const v = a?.["DROGUERIA FS"]?.[0]; if (v != null) o[c] = [Math.round(+v * 1000) / 1000]; } return o; };
async function cargarDrogStk() {
  if (S.sucStk || S.drogStkCargando) return; S.drogStkCargando = true;   // (la primera vez: también el stock de cada sucursal)
  // el stock de droguería sale del ÚLTIMO KARDEX (el mismo de la ficha y de todos los módulos); las listas publicadas solo si aún no se leyó el kardex
  if (S.karStock) S.drogStk = drogDeKardex();
  else if (!S.drogStk) try { const d = await getDoc(doc(db, "red", "stk_DROGUERIA FS")); S.drogStk = S.karStock ? drogDeKardex() : d.exists() ? d.data().p || {} : {}; } catch { S.drogStk = S.karStock ? drogDeKardex() : {}; }
  // stock y venta diaria de cada sucursal (red/stk_SUCURSAL): para ofrecer de dónde sacarlo cuando droguería no tiene
  S.sucStk = new Map();
  await Promise.all(FARMACIAS.filter(f => /^ALMACEN /.test(f)).map(async f => { try { const d = await getDoc(doc(db, "red", "stk_" + f)); if (d.exists()) S.sucStk.set(f, d.data().p || {}); } catch {} }));
  S.drogStkCargando = false; if (S.vista === "vPed") pintarPedidos(); else if (S.vista === "vRep") pintarRpCmp();
}
const puedeMarcarUrg = () => esAdmin() || ["sucursales", "kardex"].some(v => (S.perfil?.vistas || []).includes(v));
const ESTADO_U = { "": ["🔴 Pedido recién", "rojo"], viendo: ["🟠 Droguería lo está viendo", "amb"], gestionado: ["🔵 Listo para entrega en droguería", "azul"], parcial: ["🟡 Atendido parcial", "amb"], atendido: ["🟢 Atendido", "verde"], rechazado: ["⛔ Rechazado", "gris"] };
// texto del estado sin el ícono; en «Atendido parcial», con la cantidad que se atendió (de lo que pidió)
const estUTxt = (e, d) => { const b = (ESTADO_U[e?.estado || ""]?.[0] || e?.estado || "").replace(/^\S+ /, "");
  return e?.estado === "parcial" && e.qAt != null ? `${b}: ${nf(e.qAt)}${d?.q ? " de " + nf(d.q) : ""}` : b; };
// grupo del estado para los filtros: atendido (también parcial), rechazado, o no atendido
const estUGrupo = e => e === "atendido" || e === "parcial" ? "si" : e === "rechazado" ? "rech" : "no";
const estU = d => S.urgEst.get(d.id) || {};
// filtros de la lista de urgencias: con / sin stock en droguería, y atendido / no atendido
const pdPasaFiltros = d => (!S.pdStkL || !S.drogStk || ((S.drogStk[d.cod]?.[0] || 0) > 0) === (S.pdStkL === "con"))
  && (!S.pdAtL || estUGrupo(estU(d).estado || "") === S.pdAtL);
// pedidos REPETIDOS (misma sucursal y mismo producto): con «Quitar repetidos» queda solo el más reciente (no se borra nada)
const pdClaveRep = d => (d.suc || "") + "|" + (d.cod || d.nom);
const pdSinRep = l => { if (!S.pdSinRep) return l; const ya = new Set(); return l.filter(d => { const k = pdClaveRep(d); if (ya.has(k)) return false; ya.add(k); return true; }); };
const inicioDia = (n = 0) => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - n); return d; };
const inicioDiaDe = x => { const d = new Date(x); d.setHours(0, 0, 0, 0); return d; };
const hace = f => { if (!f) return ""; const m = Math.round((Date.now() - f) / 60000); return m < 1 ? "recién" : m < 60 ? `hace ${m} min` : m < 1440 ? `hace ${Math.round(m / 60)} h` : f.toLocaleDateString("es-PE", { day: "2-digit", month: "2-digit" }); };
const nomProd = d => d.nom || (d.cod ? "Código " + d.cod + " (no está en el catálogo ni en el kardex)" : "(sin producto)");
function pedidosVisibles() {
  const P = S.ped; if (!P) return [];
  const admin = esAdmin() || !miFarm(), suc = admin ? S.pdSuc : miFarm(), q = norm(S.pdQ).trim().split(/\s+/).filter(Boolean);
  const desde = S.pdDesde ? new Date(S.pdDesde + "T00:00:00") : null, hasta = S.pdHasta ? new Date(S.pdHasta + "T23:59:59") : null;
  return P.datos.filter(d => (!suc || d.suc === suc) && (!desde || !d.f || d.f >= desde) && (!hasta || !d.f || d.f <= hasta) && (!q.length || q.every(w => norm(d.x.join(" ") + " " + d.nom).includes(w))))
    .sort((a, b) => (b.f || 0) - (a.f || 0) || b.k - a.k);
}
function pintarPedidos() {
  const P = S.ped, admin = esAdmin() || !miFarm();
  $("pdNuevoA").hidden = !esAdmin(); $("pdDrive").hidden = !esAdmin(); $("pdImp").hidden = !esAdmin(); pintarPend(); $("pdDrive").href = `https://docs.google.com/spreadsheets/d/${HOJA_PEDIDOS}/edit`;
  $("pdSucF").hidden = !admin; $("pdA").hidden = !admin || !P; $("pdLista").hidden = !admin; $("pdB").hidden = admin || !P;
  $("pdSub").textContent = admin ? "Lo que cada sucursal pidió de urgencia. Se guarda en la plataforma y se actualiza al instante."
    : `Lo que ${nombreFarm(miFarm())} pidió de urgencia. Se guarda en la plataforma y se actualiza al instante.`;
  msg("pdMsg", S.pdErr || "", true);
  if (!P) { $("pdTabla").innerHTML = `<tbody><tr class="vacia"><td>${S.pdErr ? "" : "Leyendo los pedidos…"}</td></tr></tbody>`; if (!admin) $("pdLista").hidden = false; return; }
  $("pdHora").textContent = "Actualizado " + new Date(P.t).toLocaleTimeString("es-PE", { hour: "2-digit", minute: "2-digit" });
  if (!admin && P.cS < 0) { msg("pdMsg", "La hoja no tiene una columna de sucursal; consulta con Abastecimiento.", true); $("pdB").hidden = true; return; }
  if (admin) { pintarTableroUrg(P); if (esAdmin()) escucharSugAdm(); } else pintarTarjetasUrg();
}
// ---------- usuarios: tabla simple (medicamento, fecha y hora, si hay en droguería) ----------
const hayDrog = c => { if (S.drogStk == null) return '<span class="muted">…</span>'; const v = S.drogStk[c]?.[0];
  return v > 0 ? `<span class="chip verde">✓ Sí hay (${nf(v)})</span>` : c ? '<span class="chip rojo">✗ No hay</span>' : '<span class="muted">–</span>'; };
function pintarTarjetasUrg() {
  const lista = pedidosVisibles();
  $("pdTablaU").innerHTML = `<thead><tr><th>Medicamento</th><th class="der">Cant.</th><th class="der" title="Lo que tiene hoy su sucursal (último kardex)">Stock en tu sucursal</th><th>Fecha y hora del pedido</th><th>¿Hay en droguería?</th><th>Respuesta de Abastecimiento</th></tr></thead><tbody>` +
    (lista.length ? lista.map(d => `<tr><td class="p"><b>${esc(nomProd(d))}</b>${d.cod && d.nom ? `<code>${esc(d.cod)}</code>` : ""}${d.mot ? `<small class="pd-com">💬 ${esc(d.mot)}</small>` : ""}</td>
      <td class="der">${d.q ? nf(d.q) : ""}</td><td class="der">${stockMio(d.cod)}</td>
      <td class="f">${d.f ? d.f.toLocaleString("es-PE", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }) : esc(d.x[S.ped.cF] || "")}</td><td>${hayDrog(d.cod)}</td><td>${respUrg(d)}</td></tr>`).join("")
      : '<tr class="vacia"><td colspan="8">No hay pedidos en esas fechas.</td></tr>') + "</tbody>";
  pintarIndUrg(); escucharSug();
}
// lo que respondió Abastecimiento (estado y nota): solo si respondió; si no, en blanco
const respUrg = d => { const e = S.urgEst?.get(d.id); if (!e || (!e.estado && !e.nota)) return "";
  return `${e.estado ? `<span class="chip ${ESTADO_U[e.estado]?.[1] || ""}">${esc(estUTxt(e, d))}</span>` : ""}${e.nota ? `<small class="pd-com">📝 ${esc(e.nota)}</small>` : ""}`; };
// stock de la sucursal del usuario (último kardex subido; el mismo que en su módulo)
const stockMioV = c => { const f = miFarm(); if (!f || !c || !S.karStock) return null; return +(S.karStock[c]?.[f]?.[0] || 0); };
const stockMio = c => { const v = stockMioV(c); return v == null ? '<span class="muted">–</span>' : v > 0 ? `<b>${nf(Math.round(v * 100) / 100)}</b>` : '<span class="rojo-t">0</span>'; };
// indicador: cuánto está pidiendo la sucursal (hoy, 7 días, el mes) y los últimos 14 días en barras
function pintarIndUrg() {
  const f = miFarm(), l = (S.ped?.datos || []).filter(d => d.suc === f && d.f), box = $("pdInd"); if (!box) return;
  const desde = n => +inicioDia(n), mes = new Date(); mes.setDate(1); mes.setHours(0, 0, 0, 0);
  const cuenta = t => { const x = l.filter(d => +d.f >= t); return { n: x.length, u: x.reduce((a, d) => a + (+d.q || 1), 0), p: new Set(x.map(d => d.cod || d.nom)).size }; };
  const hoy = cuenta(desde(0)), sem = cuenta(desde(6)), m = cuenta(+mes), red = (S.ped?.datos || []).filter(d => d.f && +d.f >= desde(6));
  const sucs = new Set(red.map(d => d.suc).filter(Boolean)).size || 1, prom = red.length / sucs;
  const dias = Array.from({ length: 14 }, (_, i) => { const a = desde(13 - i), b = a + 864e5; return { d: new Date(a), n: l.filter(d => +d.f >= a && +d.f < b).length }; });
  const max = Math.max(1, ...dias.map(x => x.n));
  box.innerHTML = `<h3>📊 Tus pedidos de urgencia</h3>
    <div class="pd-ind-g"><div><b>${nf(hoy.n)}</b><small>hoy</small></div><div><b>${nf(sem.n)}</b><small>últimos 7 días</small></div><div><b>${nf(m.n)}</b><small>este mes</small></div></div>
    <p class="muted pd-ind-t">Este mes: <b>${nf(m.p)}</b> productos distintos · <b>${nf(m.u)}</b> unidades.<br>Últimos 7 días: tu sucursal <b>${nf(sem.n)}</b> · promedio de las sucursales <b>${nf(Math.round(prom))}</b>.</p>
    <div class="pd-barras">${dias.map(x => `<span title="${x.d.toLocaleDateString("es-PE", { day: "2-digit", month: "2-digit" })}: ${x.n} pedidos"><i style="height:${Math.round(x.n / max * 100)}%"></i><small>${x.d.getDate()}</small></span>`).join("")}</div>
    <small class="muted">Pedidos por día (últimos 14 días)</small>`;
}
// Abastecimiento: todos los comentarios de mejora, en vivo
function escucharSugAdm() {
  if (S.sugAdmSub) return pintarSugAdm(); S.sugAdmSub = true;
  S.subs.push(onSnapshot(collection(db, "sugerencias"), sn => { S.sugAdm = sn.docs.map(d => d.data()).sort((a, b) => String(b.fecha).localeCompare(String(a.fecha))); pintarSugAdm(); },
    e => { S.sugAdmSub = false; $("pdSugAdmL").innerHTML = `<p class="muted">${esc(textoError(e))}</p>`; }));
  S.subs.push(() => { S.sugAdmSub = false; });
}
function pintarSugAdm() { const l = S.sugAdm; if (!l) return;
  $("pdSugAdmL").innerHTML = l.length ? l.slice(0, 100).map(x => `<div class="sug-it"><b>${esc(x.suc ? corto(x.suc) : "")}</b> · ${esc(x.txt)}<small>${esc(x.porNombre || "")} · ${new Date(x.fecha).toLocaleString("es-PE", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" })}</small></div>`).join("") : '<p class="muted">Todavía no hay comentarios.</p>'; }
// comentarios de mejora (sugerencias/{id}): los escribe cada sucursal; los lee Abastecimiento
function escucharSug() {
  if (S.sugSub || !miFarm()) return; S.sugSub = true;
  S.subs.push(onSnapshot(query(collection(db, "sugerencias"), where("suc", "==", miFarm())), sn => {
    S.sugMias = sn.docs.map(d => d.data()).sort((a, b) => String(b.fecha).localeCompare(String(a.fecha))); pintarSugMias(); }, () => { S.sugSub = false; }));
  S.subs.push(() => { S.sugSub = false; });
}
function pintarSugMias() { const l = S.sugMias || [];
  $("sugMias").innerHTML = l.length ? `<small class="muted">Tus comentarios enviados:</small>${l.slice(0, 5).map(x => `<div class="sug-it">${esc(x.txt)}<small>${esc(x.porNombre || "")} · ${new Date(x.fecha).toLocaleString("es-PE", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}</small></div>`).join("")}` : ""; }
$("sugEnviar").addEventListener("click", async () => {
  if (S.prev) return msg("sugMsg", PREVIA.message, true);
  const t = $("sugTxt").value.trim(); if (t.length < 3) return msg("sugMsg", "Escribe tu comentario.", true);
  try { await setDoc(doc(collection(db, "sugerencias")), { suc: miFarm() || "", txt: t.slice(0, 1000), porUid: S.perfil.uid, porNombre: S.perfil.nombre || S.perfil.usuario || "", fecha: new Date().toISOString() });
    $("sugTxt").value = ""; msg("sugMsg", "✔ Gracias, tu comentario llegó a Abastecimiento."); }
  catch (x) { msg("sugMsg", textoError(x), true); }
});
// ---------- administrador: tablero ----------
function pintarTableroUrg(P) {
  // periodo: el de los filtros de arriba (Desde / Hasta); sin fechas, los últimos 7 días
  const hoy = inicioDia(0), ayer = inicioDia(1), d0 = S.pdDesde ? new Date(S.pdDesde + "T00:00:00") : inicioDia(6), d1 = S.pdHasta ? new Date(S.pdHasta + "T23:59:59") : new Date();
  const conRango = !!(S.pdDesde || S.pdHasta), fD = x => x.toLocaleDateString("es-PE", { day: "2-digit", month: "2-digit", year: "numeric" });
  const per = conRango ? `${fD(d0)} – ${fD(d1)}` : "últimos 7 días";
  $("pdRango").textContent = "Tablero: " + per + (S.pdSuc ? " · " + corto(S.pdSuc) : " · todas las sucursales");
  const enRango = d => d.f && d.f >= d0 && d.f <= d1;
  const base = P.datos.filter(d => !S.pdSuc || d.suc === S.pdSuc);
  const deHoy = base.filter(d => d.f && d.f >= hoy), deAyer = base.filter(d => d.f && d.f >= ayer && d.f < hoy), deSem = base.filter(enRango);
  const cuenta = (arr, key) => { const m = new Map(); arr.forEach(d => { const k = key(d); if (k) m.set(k, (m.get(k) || 0) + 1); }); return [...m].sort((a, b) => b[1] - a[1]); };
  const sucTop = cuenta(conRango || !deHoy.length ? deSem : deHoy, d => d.suc)[0];
  const porProd = new Map(); deSem.forEach(d => { const k = d.cod || d.nom; if (!k) return; const x = porProd.get(k) || { d, q: 0, n: 0, s: new Set(), f0: null, f1: null }; x.q += d.q || 1; x.n++; if (d.suc) x.s.add(d.suc); if (d.f) { if (!x.f0 || d.f < x.f0) x.f0 = d.f; if (!x.f1 || d.f > x.f1) x.f1 = d.f; } porProd.set(k, x); });
  const hayStk = x => S.drogStk?.[x.d.cod]?.[0] > 0;
  const todosTop = [...porProd.values()].sort((a, b) => b.s.size - a.s.size || b.q - a.q);
  const filtTop = S.drogStk == null || !S.pdStk ? todosTop : todosTop.filter(x => S.pdStk === "con" ? hayStk(x) : !hayStk(x));
  const top = S.pdTopN ? filtTop.slice(0, S.pdTopN) : filtTop;
  const dif = deHoy.length - deAyer.length, pc = conRango ? "periodo" : "semana";
  $("pdKpi").innerHTML = conRango ? `
    <div class="card pd-kpi"><small>Pedidos en el periodo</small><b class="n rojo-t">${nf(deSem.length)}</b><small>${per}</small></div>
    <div class="card pd-kpi"><small>Productos distintos</small><b class="n">${nf(porProd.size)}</b><small>en el periodo</small></div>`
    : `
    <div class="card pd-kpi"><small>Pedidos hoy</small><b class="n rojo-t">${nf(deHoy.length)}</b><small>${dif > 0 ? `▲ ${dif} más que ayer` : dif < 0 ? `▼ ${-dif} menos que ayer` : "igual que ayer"}</small></div>
    <div class="card pd-kpi"><small>Productos distintos hoy</small><b class="n">${nf(new Set(deHoy.map(d => d.cod || d.nom)).size)}</b><small>esta semana: ${nf(porProd.size)}</small></div>`;
  $("pdKpi").innerHTML += `
    <div class="card pd-kpi"><small>Sucursal que más pide${conRango ? " (periodo)" : deHoy.length ? " hoy" : " (semana)"}</small><b class="n m">${sucTop ? esc(corto(sucTop[0])) : "–"}</b><small>${sucTop ? nf(sucTop[1]) + " pedidos" : ""}</small></div>
    <div class="card pd-kpi"><small>Producto más pedido (${pc})</small><b class="n s">${top[0] ? esc(nomProd(top[0].d)) : "–"}</b><small class="cod">${top[0] ? esc(top[0].d.cod) + " · " + top[0].s.size + " sucursales" : ""}</small></div>`;
  // barras por sucursal (todas, en el periodo)
  $("pdBarH").textContent = `Pedidos por sucursal (${per})`;
  $("pdTopH").innerHTML = `<span>${S.pdTopN ? "Top " + S.pdTopN + " productos" : "Todos los productos"} más pedidos (${per})</span><span class="pd-topn">${[5, 10, 20, 50, 0].map(n => `<button type="button" class="btn sm${(S.pdTopN ?? 5) === n ? " act" : ""}" data-pdtopn="${n}">${n ? n : "Todos"}</button>`).join("")}</span>${S.drogStk != null ? `<span class="pd-topn pd-stk">${[["", "Todos"], ["con", "Con stock"], ["sin", "Sin stock"]].map(([v, t]) => `<button type="button" class="btn sm${S.pdStk === v ? " act" : ""}" data-pdstk="${v}">${t}</button>`).join("")}</span>` : ""}`;
  const barras = cuenta(P.datos.filter(enRango), d => d.suc), mx = Math.max(1, ...barras.map(b => b[1]));
  $("pdBarras").innerHTML = barras.length ? `<svg viewBox="0 0 520 ${barras.length * 30 + 6}" class="pd-svg">${barras.map(([f, n], i) => {
    const w = Math.max(4, 370 * n / mx), y = 6 + i * 30, c = ["#14306B", "#14306B", "#3d5a99", "#3d5a99", "#6b84bf", "#6b84bf"][i] || "#9fb1d9";
    return `<g class="pd-bar" data-pdsuc="${esc(f)}"><text x="0" y="${y + 13}">${esc(corto(f))}</text><rect x="100" y="${y}" width="${w}" height="18" rx="4" fill="${S.pdSuc === f ? "#F28C1E" : c}"/><text x="${106 + w}" y="${y + 14}">${n}</text></g>`; }).join("")}</svg>`
    : `<p class="muted">Sin pedidos en ${conRango ? "ese periodo" : "los últimos 7 días"}.</p>`;
  // línea: por día (hasta 2 meses) o por mes
  const nDias = Math.round((inicioDiaDe(d1) - inicioDiaDe(d0)) / 864e5) + 1, porMes = nDias > 62;
  let pts;
  if (!porMes) pts = Array.from({ length: nDias }, (_, i) => { const a = new Date(inicioDiaDe(d0).getTime() + i * 864e5), b = new Date(a.getTime() + 864e5);
    return { a, b, et: nDias <= 7 ? (+a === +hoy ? "hoy" : a.toLocaleDateString("es-PE", { weekday: "short" })) : a.toLocaleDateString("es-PE", { day: "2-digit", month: "2-digit" }) }; });
  else { pts = []; const ini = new Date(Math.max(+d0, +new Date(d1.getFullYear() - 3, d1.getMonth(), 1)));   // como máximo 36 meses
    for (let a = new Date(ini.getFullYear(), ini.getMonth(), 1); a <= d1; a = new Date(a.getFullYear(), a.getMonth() + 1, 1)) pts.push({ a: a < d0 ? d0 : a, b: new Date(a.getFullYear(), a.getMonth() + 1, 1), et: a.toLocaleDateString("es-PE", { month: "short", year: "2-digit" }) }); }
  const vals = pts.map(p => base.filter(d => d.f && d.f >= p.a && d.f < p.b && d.f <= d1).length);
  const mv = Math.max(1, ...vals), paso = pts.length > 1 ? 410 / (pts.length - 1) : 0, X = i => 40 + i * paso, Y = v => 170 - v / mv * 140, cada = Math.ceil(pts.length / 12);
  $("pdLinH").textContent = "Pedidos por " + (porMes ? "mes" : "día") + (S.pdSuc ? " · " + corto(S.pdSuc) : "");
  $("pdLinea").innerHTML = `<svg viewBox="0 0 460 200" class="pd-svg"><g stroke="#eceff3"><line x1="30" x2="450" y1="30" y2="30"/><line x1="30" x2="450" y1="100" y2="100"/><line x1="30" x2="450" y1="170" y2="170"/></g>
    <polyline points="${vals.map((v, i) => X(i) + "," + Y(v)).join(" ")}" fill="none" stroke="#F28C1E" stroke-width="3"/>
    ${vals.map((v, i) => { const ult = i === vals.length - 1, ver = i % cada === 0 || ult; return `<circle cx="${X(i)}" cy="${Y(v)}" r="${ult ? 5 : 4}" fill="#F28C1E"><title>${pts[i].et}: ${v} pedidos</title></circle>${ver ? `<text x="${X(i)}" y="${Y(v) - 10}" text-anchor="middle" class="${ult ? "hoy" : ""}">${v}</text>
      <text x="${X(i)}" y="192" text-anchor="middle" class="dia">${pts[i].et}</text>` : ""}`; }).join("")}</svg>`;
  // top 5 con el stock de droguería
  // sin stock en droguería: sucursales que lo tienen y no lo mueven (sin venta) o lo mueven lento (su stock le dura más de 60 días)
  const fx1 = v => Number(v || 0).toLocaleString("es-PE", { maximumFractionDigits: 1 });
  const otras = otrasSucs;
  const stDrog = (c, pidieron) => { const v = S.drogStk?.[c]?.[0]; if (S.drogStk == null) return "";
    if (v > 0) return `<span class="chip verde">Con stock: ${nf(v)}</span>`;
    const o = otras(c, pidieron || new Set());
    return '<span class="chip rojo">Sin stock</span>' + (o.length ? `<div class="pd-otras"><small class="muted">Pedir a otra sucursal:</small>${o.slice(0, 5).map(x => `<span class="pd-otra" title="Stock ${fx1(x.st)} · venta diaria ${fx1(x.d)}${x.d > 0 ? " · le dura " + Math.round(x.cob) + " días" : ""}"><b>${esc(corto(x.f))}</b> ${fx1(x.st)} <i>${x.d > 0 ? "lento · " + Math.round(x.cob) + " d" : "sin movimiento"}</i></span>`).join("")}${o.length > 5 ? `<small class="muted">+${o.length - 5} más</small>` : ""}</div>`
      : S.sucStk?.size ? '<div class="pd-otras"><small class="muted">Ninguna sucursal lo tiene sin mover</small></div>' : ""); };
  const fDia = f => f.toLocaleDateString("es-PE", { day: "2-digit", month: "2-digit", year: "numeric" }), fHora = f => f.toLocaleTimeString("es-PE", { hour: "2-digit", minute: "2-digit" });
  const fSol = x => !x.f1 ? "" : x.n === 1 || +inicioDiaDe(x.f0) === +inicioDiaDe(x.f1) ? `${fDia(x.f1)}<br><small class="muted">${x.n === 1 ? fHora(x.f1) : fHora(x.f0) + " – " + fHora(x.f1)}</small>`
    : `${fDia(x.f0)} – ${fDia(x.f1)}<br><small class="muted">${nf(x.n)} solicitudes</small>`;
  // último «CARGO ENVIO» del producto en cada sucursal que lo pidió (kardex general)
  const ultAbSucs = (c, sucs) => { const l = [...sucs].map(f => [f, S.ultAbast?.[c]?.[f]]);
    return `<div class="pd-ultab">${l.map(([f, u]) => { if (!u) return `<span><b>${esc(corto(f))}</b> <span class="muted">sin registro</span></span>`;
      const [a, m, di] = u[0].slice(0, 10).split("-"), dias = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(+a, m - 1, +di)) / 864e5);
      return `<span><b>${esc(corto(f))}</b> ${di}/${m}/${a.slice(2)} · ${nf(Math.round(u[1] * 100) / 100)} <small class="muted">(hace ${nf(dias)} d)</small></span>`; }).join("")}</div>`; };
  $("pdTop").innerHTML = `<thead><tr><th>Producto</th><th>Sucursales que lo pidieron</th><th class="der">Cant.</th><th>Fecha de solicitud</th><th>En droguería</th>${esAdmin() ? "<th>Último abastecimiento</th>" : ""}</tr></thead><tbody>` +
    (top.length ? top.map(x => `<tr><td class="p"><b>${esc(nomProd(x.d))}</b><code>${esc(x.d.cod)}</code></td><td>${[...x.s].map(f => `<span class="tag">${esc(corto(f))}</span>`).join(" ")} <b>${x.s.size}</b></td><td class="der"><b>${nf(x.q)}</b></td><td class="f">${fSol(x)}</td><td>${stDrog(x.d.cod, x.s)}</td>${esAdmin() ? `<td>${ultAbSucs(x.d.cod, x.s)}</td>` : ""}</tr>`).join("")
      : `<tr class="vacia"><td colspan="6">${S.pdStk && todosTop.length ? `Ningún producto ${S.pdStk === "con" ? "con" : "sin"} stock en droguería en ${conRango ? "ese periodo" : "esta semana"}.` : `Sin pedidos en ${conRango ? "ese periodo" : "esta semana"}.`}</td></tr>`) + "</tbody>";
  // movimiento de cada sucursal: venta diaria publicada (red/stk_SUCURSAL) y pedidos urgentes del periodo, con su % del total
  const movBox = $("pdMov") && $("pdMovBox"); if (movBox) {
    const pedS = new Map(cuenta(P.datos.filter(enRango), d => d.suc)), filas = FARMACIAS.filter(f => /^ALMACEN /.test(f)).map(f => {
      const p = S.sucStk?.get(f) || {}; let v = 0, n = 0; for (const c in p) { const d = +p[c][1] || 0; if (d > 0) { v += d; n++; } }
      return { f, v, n, ped: pedS.get(f) || 0 }; }).filter(x => x.v > 0 || x.ped > 0);
    const tv = filas.reduce((a, x) => a + x.v, 0), tp = filas.reduce((a, x) => a + x.ped, 0), pc = (a, t) => t ? (a / t * 100).toLocaleString("es-PE", { maximumFractionDigits: 1 }) + " %" : "–";
    filas.sort((a, b) => b.v - a.v || b.ped - a.ped);
    movBox.hidden = !filas.length;
    if (!movBox.hidden) {
      const mx = Math.max(...filas.map(x => tv ? x.v / tv : 0), 1e-9);
      $("pdMov").innerHTML = `<thead><tr><th class="der">#</th><th>Sucursal</th><th class="der">Venta por día</th><th class="der">Productos que se venden</th><th>% del movimiento total</th><th class="der">Pedidos urgentes (${per})</th><th class="der">% de pedidos</th></tr></thead><tbody>` +
        filas.map((x, i) => `<tr><td class="der">${i + 1}</td><td><b>${esc(corto(x.f))}</b></td><td class="der">${fx1(x.v)}</td><td class="der">${nf(x.n)}</td>
          <td><span class="pd-pct"><span style="width:${tv ? Math.round(x.v / tv / mx * 100) : 0}%"></span></span> <b>${pc(x.v, tv)}</b></td><td class="der">${nf(x.ped)}</td><td class="der">${pc(x.ped, tp)}</td></tr>`).join("") +
        `<tr class="tot"><td></td><td><b>Total</b></td><td class="der"><b>${fx1(tv)}</b></td><td></td><td><b>${tv ? "100 %" : "–"}</b></td><td class="der"><b>${nf(tp)}</b></td><td class="der"><b>${tp ? "100 %" : "–"}</b></td></tr></tbody>`;
      $("pdMovNota").textContent = "Movimiento = suma de la venta diaria promedio de todos los productos de la sucursal (la que se publica con las listas a sucursales). Ordenado de mayor a menor.";
    }
  }
  // resumen por sucursal (filtro) y lista de pedidos para marcarlos
  const res = $("pdRes"); res.hidden = P.cS < 0;
  if (P.cS >= 0) res.innerHTML = cuenta(P.datos, d => d.suc || "?").map(([f, c]) => `<button type="button" class="pd-chip${S.pdSuc === f ? " act" : ""}" data-pdsuc="${esc(f)}">${esc(f === "?" ? "Sin reconocer" : corto(f))} <b>${nf(c)}</b></button>`).join("");
  if (!$("pdSuc").options.length) $("pdSuc").innerHTML = `<option value="">Todas</option>` + FARMACIAS.filter(f => /^ALMACEN /.test(f)).map(f => `<option value="${esc(f)}">${esc(corto(f))}</option>`).join("");
  $("pdSuc").value = S.pdSuc;
  // filtro de la lista: con stock / sin stock en droguería (o todos)
  const lista0 = pedidosVisibles().filter(pdPasaFiltros), lista = pdSinRep(lista0), vis = lista.slice(0, S.pdMostrar), marca = puedeMarcarUrg();
  // fechas de cada pedido repetido (de la más reciente a la más antigua)
  const repDe = new Map(); for (const d of lista0) { const k = pdClaveRep(d); (repDe.get(k) || repDe.set(k, []).get(k)).push(d); }
  const fCorta = f => f ? f.toLocaleString("es-PE", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "";
  const repTxt = d => { const g = repDe.get(pdClaveRep(d)); if (!g || g.length < 2) return ""; const i = g.indexOf(d);
    return i === 0 ? `<small class="pd-rep" title="${esc(g.slice(1).map(x => fCorta(x.f) + (x.q ? " · " + nf(x.q) : "")).join("\n"))}">🔁 pedido ${g.length} veces · antes: ${esc(g.slice(1, 4).map(x => fCorta(x.f)).join(", "))}${g.length > 4 ? "…" : ""}</small>`
      : `<small class="pd-rep viejo">🔁 repetido · el último es del ${esc(fCorta(g[0].f))}</small>`; };
  document.querySelectorAll("#pdRepL [data-pdrep]").forEach(b => b.classList.toggle("act", (b.dataset.pdrep === "1") === !!S.pdSinRep));
  document.querySelectorAll("#pdStkL [data-pdstkl]").forEach(b => b.classList.toggle("act", b.dataset.pdstkl === (S.pdStkL || "")));
  document.querySelectorAll("#pdAtL [data-pdatl]").forEach(b => b.classList.toggle("act", b.dataset.pdatl === (S.pdAtL || "")));
  // stock de la sucursal que pidió (solo el administrador): red/stk_SUCURSAL, se publica con las listas de atención
  const verStkSuc = esAdmin() && !!S.sucStk?.size;
  const stkSucTxt = d => { const m = d.suc && S.sucStk.get(d.suc); if (!m) return '<span class="muted">–</span>'; const v = +(m[d.cod]?.[0] || 0);
    return v > 0 ? `<b>${nf(Math.round(v * 100) / 100)}</b>` : '<span class="rojo-t">0</span>'; };
  // cuánto le dura el stock con el que cuenta la sucursal: stock ÷ venta diaria (red/stk_SUCURSAL: [stock, venta diaria])
  const leDuraSucV = d => { const x = d.suc && S.sucStk?.get(d.suc)?.[d.cod]; if (!x) return null; const [st, vd] = x; return vd > 0 ? Math.round((+st || 0) / vd) : (+st > 0 ? Infinity : 0); };
  const leDuraSuc = d => { const v = leDuraSucV(d); return v == null ? '<span class="muted">–</span>' : v === Infinity ? '<span class="muted">sin venta</span>' : `<span class="${v < 7 ? "rojo-t" : ""}">${nf(v)} d</span>`; };
  const ultCompTxt = c => { const u = c && S.ultCompra?.[c]; if (!u) return '<span class="muted">–</span>';
    const [a, m, di] = u[0].slice(0, 10).split("-"), dias = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(+a, m - 1, +di)) / 864e5);
    return `${di}/${m}/${a.slice(2)} · <b>${nf(Math.round(u[1] * 100) / 100)}</b><br><small class="muted">hace ${nf(dias)} día${dias === 1 ? "" : "s"}</small>${provUlt(c, u) ? `<small class="pd-prov" title="A quién se le hizo la última compra">${esc(provUlt(c, u))}</small>` : ""}`; };
  const ultAbTxt = d => { const u = d.suc && S.ultAbast?.[d.cod]?.[d.suc]; if (!u) return '<span class="muted">–</span>';
    const [a, m, di] = u[0].slice(0, 10).split("-"), dias = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(+a, m - 1, +di)) / 864e5);
    return `${di}/${m}/${a.slice(2)} · <b>${nf(Math.round(u[1] * 100) / 100)}</b><br><small class="muted">hace ${nf(dias)} día${dias === 1 ? "" : "s"}</small>`; };
  $("pdTit").textContent = `Pedidos recientes · ${nf(lista.length)}`;
  $("pdTabla").innerHTML = `<thead><tr><th>Fecha</th>${P.cS >= 0 ? "<th>Sucursal</th>" : ""}<th>Producto</th><th class="der">Cant.</th>${verStkSuc ? '<th class="der" title="Stock de esa sucursal según el último kardex publicado">Stock suc.</th><th class="der" title="Para cuántos días le alcanza su stock: stock ÷ su venta diaria">Le dura</th><th title="Último «CARGO ENVIO» de ese producto en esa sucursal (kardex general)">Último abastecimiento</th><th title="Última compra que ingresó a droguería («CARGO COMPRA» del kardex general)">Último ingreso (compra)</th><th>En droguería</th>' : ""}<th>Motivo</th><th>Pidió</th><th>Estado</th><th>Nota</th></tr></thead><tbody>` +
    (vis.length ? vis.map(d => { const e = estU(d), k = e.estado || "";
      return `<tr data-uid="${esc(d.id)}"><td class="f">${d.f ? d.f.toLocaleString("es-PE", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : ""}</td>${P.cS >= 0 ? `<td><b>${esc(d.suc ? corto(d.suc) : "¿" + (d.x[P.cS] || "") + "?")}</b></td>` : ""}
        <td class="p"><a href="#" class="rp-fp" data-fichap="${esc(d.cod)}" data-fichaf="${esc(d.suc || "")}" title="Ver su historial: real vs. pronóstico, reparto por farmacia y la proyección de esta sucursal"><b>${esc(nomProd(d))}</b></a><code>${esc(d.cod)}</code>${d.lab || prodCat(d.cod)?.ln ? `<small class="pd-labp">${esc(d.lab || prodCat(d.cod)?.ln)}</small>` : ""}${repTxt(d)}</td><td class="der">${d.q ? nf(d.q) : ""}</td>${verStkSuc ? `<td class="der">${stkSucTxt(d)}</td><td class="der">${leDuraSuc(d)}</td><td>${ultAbTxt(d)}</td><td>${ultCompTxt(d.cod)}</td><td class="pd-endrog">${stDrog(d.cod, new Set([d.suc]))}</td>` : ""}<td>${esc(d.mot)}</td><td>${d.quien ? esc(d.quien) : '<span class="muted">–</span>'}</td>
        <td>${marca ? `<select class="pd-est ${ESTADO_U[k][1]}" data-uest>${Object.entries(ESTADO_U).map(([v, [t]]) => `<option value="${v}" ${v === k ? "selected" : ""}>${t}</option>`).join("")}</select>${k === "parcial" ? `<label class="pd-qat">Se atendió <input type="number" min="0" step="1" data-uqat value="${e.qAt ?? ""}" placeholder="cant."> ${d.q ? "de " + nf(d.q) : ""}</label>` : ""}` : `<span class="chip ${ESTADO_U[k][1]}">${esc(estUTxt(e, d))}</span>`}</td>
        <td>${marca ? `<input class="pd-nota" data-unota maxlength="120" placeholder="Ej. en tránsito, guía GR…" value="${esc(e.nota || "")}">` : esc(e.nota || "")}</td></tr>`; }).join("")
      : `<tr class="vacia"><td colspan="11">No hay pedidos con estos filtros.</td></tr>`) + "</tbody>";
  $("pdMas").innerHTML = lista.length > vis.length ? `<button class="btn" type="button" id="pdMasBtn">Ver más (de ${nf(lista.length)})</button>` : "";
}
// sucursales que tienen el producto sin moverlo (sin venta) o lento (su stock le dura más de 60 días), sin las que lo pidieron
function otrasSucs(c, pidieron) { const l = [];
  for (const [f, p] of S.sucStk || []) { if (pidieron.has(f)) continue; const x = p[c]; if (!x) continue; const [st, d] = x; if (!(st >= 1)) continue;
    const cob = d > 0 ? st / d : Infinity; if (cob <= 60) continue; l.push({ f, st, d, cob }); }
  return l.sort((a, b) => b.cob - a.cob || b.st - a.st); }
async function marcarUrg(tr) {
  const d = S.ped?.datos.find(x => x.id === tr.dataset.uid); if (!d) return;
  const estado = tr.querySelector("[data-uest]").value, nota = tr.querySelector("[data-unota]").value.trim().slice(0, 120), iq = tr.querySelector("[data-uqat]");
  // cantidad atendida (solo en «Atendido parcial»): la del cuadro, o la que ya tenía guardada
  const qAt = estado !== "parcial" ? null : iq && iq.value !== "" ? Math.max(0, Math.round(+iq.value || 0)) : estU(d).qAt ?? null;
  try {
    if (!estado && !nota) await deleteDoc(doc(db, "urgencia_estado", d.id));
    else await setDoc(doc(db, "urgencia_estado", d.id), { estado, nota, ...(qAt != null ? { qAt } : {}), suc: d.suc || "", cod: d.cod || "", porUid: S.perfil.uid, porNombre: S.perfil.nombre || S.perfil.usuario, fecha: serverTimestamp() });
    toast(estado === "parcial" && qAt == null ? "Escriba la cantidad que se atendió" : "Pedido actualizado");
    if (estado === "parcial" && qAt == null) setTimeout(() => document.querySelector(`tr[data-uid="${CSS.escape(d.id)}"] [data-uqat]`)?.focus(), 400);
  } catch (x) { toast(textoError(x)); }
}
$("pdTabla").addEventListener("change", e => { const tr = e.target.closest("tr[data-uid]"); if (tr && e.target.matches("[data-uest],[data-unota],[data-uqat]")) marcarUrg(tr); });
$("pdAct").addEventListener("click", () => { cargarPedidos(); reintentarPend(true); pintarPedidos(); });
$("pdImp").addEventListener("click", importarHoja);
$("pdSuc").addEventListener("change", e => { S.pdSuc = e.target.value; pintarPedidos(); });
$("pdTopH").addEventListener("click", e => { const b = e.target.closest("[data-pdtopn]"); if (b) { S.pdTopN = +b.dataset.pdtopn; pintarPedidos(); return; } const k = e.target.closest("[data-pdstk]"); if (k) { S.pdStk = k.dataset.pdstk; pintarPedidos(); } });
$("pdLimpiar").addEventListener("click", () => { S.pdSuc = S.pdDesde = S.pdHasta = ""; $("pdDesde").value = $("pdHasta").value = $("pdDesde2").value = $("pdHasta2").value = ""; pintarPedidos(); });
["pdQ", "pdQ2"].forEach(id => $(id).addEventListener("input", e => { S.pdQ = e.target.value; pintarPedidos(); }));
// fechas: mientras se escribe el año, el navegador da valores incompletos (año 0002, 0020…): se ignoran hasta que el año sea válido
const fechaOk = v => !v || (/^\d{4}-\d{2}-\d{2}$/.test(v) && +v.slice(0, 4) >= 2020 && +v.slice(0, 4) <= 2100);
["pdDesde", "pdDesde2"].forEach(id => $(id).addEventListener("change", e => { if (!fechaOk(e.target.value)) return; S.pdDesde = e.target.value; pintarPedidos(); }));
["pdHasta", "pdHasta2"].forEach(id => $(id).addEventListener("change", e => { if (!fechaOk(e.target.value)) return; S.pdHasta = e.target.value; pintarPedidos(); }));
["pdRes", "pdBarras"].forEach(id => $(id).addEventListener("click", e => { const b = e.target.closest("[data-pdsuc]"); if (!b) return; S.pdSuc = S.pdSuc === b.dataset.pdsuc ? "" : b.dataset.pdsuc; pintarPedidos(); }));
$("pdRepL").addEventListener("click", e => { const b = e.target.closest("[data-pdrep]"); if (!b) return; S.pdSinRep = b.dataset.pdrep === "1"; S.pdMostrar = 200; pintarPedidos(); });
$("pdAtL").addEventListener("click", e => { const b = e.target.closest("[data-pdatl]"); if (!b) return; S.pdAtL = b.dataset.pdatl; S.pdMostrar = 200; pintarPedidos(); });
$("pdStkL").addEventListener("click", e => { const b = e.target.closest("[data-pdstkl]"); if (!b) return; S.pdStkL = b.dataset.pdstkl; S.pdMostrar = 200; pintarPedidos(); });
$("pdMas").addEventListener("click", e => { if (e.target.closest("#pdMasBtn")) { S.pdMostrar += 200; pintarPedidos(); } });
["pdXls", "pdXls2"].forEach(id => $(id).addEventListener("click", () => {
  const P = S.ped; if (!P) return;
  const cols = P.cab.map((h, i) => i).filter(i => P.cab[i]);
  if (!(esAdmin() || !miFarm())) { const ds = pedidosVisibles().map(d => ({ "Código": d.cod, Medicamento: nomProd(d), "Fecha y hora": d.f || "", "¿Hay en droguería?": S.drogStk?.[d.cod]?.[0] > 0 ? "Sí (" + S.drogStk[d.cod][0] + ")" : "No", "Estado (Abastecimiento)": (() => { const e = S.urgEst?.get(d.id); return e?.estado ? estUTxt(e, d) : ""; })(), Nota: S.urgEst?.get(d.id)?.nota || "" }));
    if (!ds.length) return toast("No hay pedidos para descargar."); return excelDe(ds, "Urgencias", "agotados_urgencia_" + corto(miFarm()).replace(/\W+/g, "_").toLowerCase()); }
  const datos = pdSinRep(pedidosVisibles().filter(pdPasaFiltros)).map(d => { const e = estU(d);
    // lo mismo que se ve en la tabla: stock de la sucursal, último abastecimiento, droguería y otras sucursales
    const r2 = v => Math.round((+v || 0) * 100) / 100, stS = d.suc && S.sucStk?.get(d.suc), u = d.suc && S.ultAbast?.[d.cod]?.[d.suc];
    const dias = u ? Math.round((new Date().setHours(0, 0, 0, 0) - new Date(+u[0].slice(0, 4), +u[0].slice(5, 7) - 1, +u[0].slice(8, 10))) / 864e5) : "";
    const sd = S.drogStk?.[d.cod]?.[0], ot = sd > 0 ? [] : otrasSucs(d.cod, new Set([d.suc]));
    return Object.fromEntries([["Sucursal (reconocida)", d.suc ? corto(d.suc) : ""], ["Código", d.cod], ["Producto (catálogo)", d.nom], ["Cantidad pedida", d.q || ""], ["Pidió", d.quien || ""],
      ["Stock de la sucursal", stS ? r2(stS[d.cod]?.[0]) : ""], ["Le dura (días)", stS && stS[d.cod] ? (stS[d.cod][1] > 0 ? Math.round((+stS[d.cod][0] || 0) / stS[d.cod][1]) : (+stS[d.cod][0] > 0 ? "sin venta" : 0)) : ""], ["Último abastecimiento", u ? u[0].slice(0, 10).split("-").reverse().join("/") : ""], ["Cantidad abastecida", u ? r2(u[1]) : ""], ["Días desde el abastecimiento", dias],
      ["Último ingreso (compra)", S.ultCompra?.[d.cod] ? S.ultCompra[d.cod][0].slice(0, 10).split("-").reverse().join("/") : ""], ["Cantidad que ingresó", S.ultCompra?.[d.cod] ? r2(S.ultCompra[d.cod][1]) : ""],
      ["Stock droguería", S.drogStk ? r2(sd) : ""], ["Pedir a otra sucursal", ot.map(x => `${corto(x.f)} ${r2(x.st)} (${x.d > 0 ? "lento, " + Math.round(x.cob) + " d" : "sin movimiento"})`).join(" · ")],
      ["Estado", estUTxt(e, d)], ["Cantidad atendida", e.estado === "atendido" ? d.q || "" : e.estado === "parcial" ? e.qAt ?? "" : e.estado === "rechazado" ? 0 : ""], ["Nota", e.nota || ""],
      ...cols.map(i => [P.cab[i], d.x[i] || ""])]); });
  if (!datos.length) return toast("No hay pedidos para descargar.");
  const suc = esAdmin() || !miFarm() ? S.pdSuc : miFarm();
  excelDe(datos, "Urgencias", "agotados_urgencia_" + (suc ? corto(suc) : "todas").replace(/\W+/g, "_").toLowerCase());
}));

// ---------- pedir desde la página: se guarda en la plataforma (urgencias). Se guarda TODO, aunque el código no esté en el catálogo. ----------
S.urgNuevo = []; S.urgBus = "";
function abrirNuevoUrg() { cargarCatVivo(); $("urgCom").value = ""; S.urgNuevo = []; S.urgBus = ""; S.urgSucSel = miFarm() || ""; msg("urgMsg", ""); pintarNuevoUrg(); $("urgDlg").showModal(); $("urgBus").focus(); }
function pintarNuevoUrg() {
  const fija = !!miFarm() && !esAdmin();
  $("urgSucBox").innerHTML = fija ? `<b>${esc(nombreFarm(miFarm()))}</b> <small class="muted">(tu sucursal)</small>`
    : `<select id="urgSuc"><option value="">Elige la sucursal…</option>${FARMACIAS.filter(f => /^ALMACEN /.test(f)).map(f => `<option value="${esc(f)}" ${S.urgSucSel === f ? "selected" : ""}>${esc(corto(f))}</option>`).join("")}</select>`;
  $("urgSel").innerHTML = S.urgNuevo.length ? S.urgNuevo.map((p, k) => `<span class="fs-alt urg-it"><b>${esc(p.c)}</b> ${p.n ? esc(p.n) : '<i class="muted">(no está en el catálogo)</i>'} ${(() => { const v = stockMioV(p.c); return v == null ? "" : `<small class="urg-stk">Tu stock: <b class="${v > 0 ? "" : "rojo-t"}">${nf(Math.round(v * 100) / 100)}</b></small>`; })()} <label class="urg-q">Cantidad <input type="number" min="1" step="1" value="${p.q || 1}" data-urg-q="${k}" inputmode="numeric"></label> <button type="button" class="enlace" data-urg-quitar="${k}">Quitar</button></span>`).join("")
    : '<small class="muted">Busca y agrega los productos que necesitas (puedes agregar varios).</small>';
  $("urgEnviar").textContent = S.urgNuevo.length > 1 ? `Enviar pedido (${S.urgNuevo.length} productos)` : "Enviar pedido";
}
$("pdNuevo").addEventListener("click", abrirNuevoUrg);
$("pdNuevoA").addEventListener("click", abrirNuevoUrg);
$("urgBus").addEventListener("input", e => {
  S.urgBus = e.target.value; const box = $("urgRes");
  const t = S.urgBus.trim(), num = /^\d{3,6}$/.test(t), libre = t.length >= 2 && !prodCat(t) && !S.urgNuevo.some(a => (a.c || a.n) === t);
  if (libre && num && Date.now() - (S.catVivoT || 0) > 60000) cargarCatVivo(true).then(n => { if (n && $("urgBus").value === e.target.value) $("urgBus").dispatchEvent(new Event("input")); });
  box.innerHTML = resBusqueda({ c: "" }, S.urgBus, p => S.urgNuevo.some(a => a.c === p.c), "data-urg-add")
    + (libre ? `<button type="button" data-urg-cod="${esc(t)}"><b>${esc(t)}</b> Agregar ${num ? "este código" : "este texto"} tal cual (no está en el catálogo)</button>` : ""); box.hidden = !t;
});
$("urgDlg").addEventListener("change", e => { if (e.target.id === "urgSuc") S.urgSucSel = e.target.value; });
$("urgDlg").addEventListener("input", e => { const q = e.target.closest("[data-urg-q]"); if (q) { const p = S.urgNuevo[+q.dataset.urgQ]; if (p) p.q = Math.max(1, Math.round(+q.value || 1)); } });
$("urgDlg").addEventListener("click", async e => {
  if (e.target.closest("[data-cerrar-dlg]") || e.target === $("urgDlg")) return $("urgDlg").close();
  const a = e.target.closest("[data-urg-add]");
  if (a) { const p = S.catIdx.get(a.dataset.urgAdd); if (p) S.urgNuevo.push({ c: p.c, n: p.n, q: 1 }); $("urgBus").value = S.urgBus = ""; $("urgRes").hidden = true; pintarNuevoUrg(); $("urgBus").focus(); return; }
  const lc = e.target.closest("[data-urg-cod]");
  if (lc) { const t = lc.dataset.urgCod; S.urgNuevo.push(/^\d+$/.test(t) ? { c: t, n: "", q: 1 } : { c: "", n: t, q: 1 }); $("urgBus").value = S.urgBus = ""; $("urgRes").hidden = true; pintarNuevoUrg(); $("urgBus").focus(); return; }
  const q = e.target.closest("[data-urg-quitar]"); if (q) { S.urgNuevo.splice(+q.dataset.urgQuitar, 1); return pintarNuevoUrg(); }
  if (!e.target.closest("#urgEnviar")) return;
  if (S.prev) return msg("urgMsg", PREVIA.message, true);
  const suc = !esAdmin() && miFarm() ? miFarm() : S.urgSucSel;
  if (!suc) return msg("urgMsg", "Elige la sucursal.", true);
  if (!S.urgNuevo.length) return msg("urgMsg", "Agrega al menos un producto.", true);
  const b = $("urgEnviar"); b.disabled = true; msg("urgMsg", "Guardando en la plataforma…");
  const ahora = new Date().toISOString(), por = S.perfil.nombre || S.perfil.usuario || "";
  const regs = S.urgNuevo.map(p => ({ id: doc(collection(db, "urgencias")).id, data: { suc, cod: String(p.c || "").trim(), nom: p.n || "", q: Math.max(1, Math.round(+p.q || 1)), mot: ($("urgCom").value || "").trim().slice(0, 300),
    porUid: S.perfil.uid, porNombre: por, f: ahora, origen: "pagina" } }));
  guardarPend([...leerPend(), ...regs]);   // primero, una copia en este equipo: si algo falla, no se pierde
  S.urgVuelo = new Set(regs.map(r => r.id));
  S.urgNuevo = [];
  try {
    await guardarUrg(regs);
    guardarPend(leerPend().filter(x => !regs.some(r => r.id === x.id)));
    $("urgDlg").close(); const n = regs.length; toast(`✔ Pedido guardado en la plataforma (${n} producto${n === 1 ? "" : "s"}).`);
  } catch (x) {
    S.pendErr = errUrg(x); pintarNuevoUrg();
    const t = `⚠ EL PEDIDO NO SE GUARDÓ EN LA PLATAFORMA.\n\n${S.pendErr}\n\nNo se perdió: quedó guardado en este equipo y se reintenta solo cada 30 segundos (también con «Reintentar ahora» en Pedidos). No lo vuelva a registrar.`;
    msg("urgMsg", t.replace(/\n+/g, " "), true); alert(t);
  }
  finally { b.disabled = false; S.urgVuelo = null; pintarPend(); }
});

/* ===================== RECEPCIÓN DE PEDIDOS =====================
   Abastecimiento sube la lista de lo que droguería entrega a cada sucursal (el Excel «Sucursal_dd-mm-aa»):
   entregas/{id} = { suc, fecha, items: [{ c, n, l, q }], archivo, porNombre, creado }.
   La sucursal revisa cada producto al recibirlo: entrega_resp/{idEntrega}__{código} = { ent, suc, dia, cod, estado, q, nota, porUid, porNombre, fecha }. */
const ENT_EST = [["ok", "✔ Correcto", "verde"], ["cruzado", "Cruzado (llegó otro producto)", "rojo"], ["danado", "Dañado", "rojo"], ["cantidad", "Cantidad incorrecta", "amb"],
  ["lote", "Lote no coincide", "amb"], ["fecha_corta", "Fecha corta", "amb"], ["no_llego", "No llegó", "rojo"], ["otro", "Otro", "amb"]];
const entEst = id => ENT_EST.find(e => e[0] === id);
S.ent = null; S.entResp = new Map(); S.entSel = ""; S.entSuc = "";
function escucharEnt() {
  // la escucha es de un usuario: si cambia (cerró sesión y entró otro, o vista previa) se vuelve a escuchar solo lo suyo
  const clave = (S.perfil?.uid || "") + "|" + (esAdmin() ? "*" : miFarm() || "");
  if (S.entSub && S.entClave === clave) return;
  S.entUnsub?.(); S.entUnsub = null;
  S.entSub = true; S.entClave = clave; S.ent = null; S.entResp = new Map(); S.entSel = ""; S.entSuc = "";
  const suc = esAdmin() ? null : miFarm();
  if (!esAdmin() && !suc) { S.ent = []; return; }
  const qE = suc ? query(collection(db, "entregas"), where("suc", "==", suc)) : collection(db, "entregas");
  const subs = [];
  S.entUnsub = () => { subs.forEach(u => u()); subs.length = 0; };
  S.subs.push(() => { S.entUnsub?.(); S.entUnsub = null; S.entSub = false; S.ent = null; S.entResp = new Map(); S.entSel = ""; });
  subs.push(onSnapshot(qE, sn => { S.ent = sn.docs.map(d => { const x = d.data(); return { id: d.id, ...x, items: unirItems(x.items) }; }).sort((a, b) => (b.fecha || "").localeCompare(a.fecha || "") || (b.creado || "").localeCompare(a.creado || "")); S.entErr = ""; if (S.vista === "vEnt") pintarEnt(); },
    e => { S.entErr = textoError(e); S.entSub = false; if (S.vista === "vEnt") pintarEnt(); }));
  // respuestas: la sucursal las suyas; Abastecimiento, las de los últimos 120 días
  const qR = suc ? query(collection(db, "entrega_resp"), where("suc", "==", suc)) : query(collection(db, "entrega_resp"), where("dia", ">=", new Date(Date.now() - 120 * 864e5).toISOString().slice(0, 10)));
  subs.push(onSnapshot(qR, sn => { S.entResp = new Map(sn.docs.map(d => [d.id, d.data()])); if (S.vista === "vEnt") pintarEnt(); }, () => {}));
}
// el mismo producto repetido en la lista (varias filas del Excel): una sola fila con la cantidad sumada
function unirItems(l) { const m = new Map();
  for (const it of l || []) { const x = m.get(it.c); if (x) x.q = Math.round(((+x.q || 0) + (+it.q || 0)) * 1000) / 1000; else m.set(it.c, { ...it }); }
  return [...m.values()]; }
const respEnt = (e, c) => S.entResp.get(e.id + "__" + c);
function resumenEnt(e) { let rev = 0, prob = 0; for (const it of e.items || []) { const r = respEnt(e, it.c); if (r) { rev++; if (r.estado !== "ok") prob++; } } return { rev, prob, n: (e.items || []).length }; }
function pintarEnt() {
  const admin = esAdmin();
  $("entAcc").hidden = !admin; $("entFil").hidden = !admin; $("entCabeza").hidden = !admin;
  $("entSub").textContent = admin ? "Suba la lista de cada sucursal; ellas revisan cada producto al recibirlo y usted ve lo que llegó bien y lo que no."
    : `Lo que droguería le entrega a ${nombreFarm(miFarm())}. Revise cada producto al recibirlo y márquelo: ✔ si está correcto o el problema que encontró.`;
  msg("entMsg", S.entErr || "", true);
  if (admin && !$("entSuc").options.length) $("entSuc").innerHTML = `<option value="">Todas</option>` + FARMACIAS.filter(f => /^ALMACEN /.test(f)).map(f => `<option value="${esc(f)}">${esc(corto(f))}</option>`).join("");
  if (admin) $("entSuc").value = S.entSuc;
  if (!S.ent) { $("entLista").innerHTML = '<p class="muted">Cargando…</p>'; return; }
  const lista = S.ent.filter(e => admin ? (!S.entSuc || e.suc === S.entSuc) : e.suc === miFarm());
  $("entLista").innerHTML = lista.length ? lista.slice(0, 60).map(e => { const r = resumenEnt(e), pct = r.n ? Math.round(r.rev / r.n * 100) : 0;
    return `<button type="button" class="card ent-card${S.entSel === e.id ? " act" : ""}" data-ent="${esc(e.id)}"><b>${esc(admin ? corto(e.suc) : (e.tipo || "Entrega"))}${admin && e.tipo ? ` · <span class="tag m-sobre">${esc(e.tipo)}</span>` : ""} · ${fDia(e.fecha)}</b>
      <small>${nf(r.n)} productos · revisados ${nf(r.rev)} (${pct} %)${r.prob ? ` · <span class="rojo-t">${nf(r.prob)} con observación</span>` : ""}</small>
      <span class="ent-barra"><i style="width:${pct}%"></i></span></button>`; }).join("")
    : `<p class="muted">${admin ? "Todavía no hay listas. Súbalas con «⬆ Subir listas (Excel)»." : "Todavía no hay entregas para su sucursal."}</p>`;
  const e = lista.find(x => x.id === S.entSel) || (!admin ? lista[0] : null);
  if (e && !S.entSel) S.entSel = e.id;
  pintarEntDet(e);
}
function pintarEntDet(e) {
  const box = $("entDet"); box.hidden = !e; if (!e) return;
  const admin = esAdmin(), puede = !S.prev && (admin || e.suc === miFarm()), r = resumenEnt(e), pct = r.n ? Math.round(r.rev / r.n * 100) : 0, dis = puede ? "" : "disabled";
  const quien = x => `<small class="ent-quien">${esc(x.porNombre || "")} · ${fFecha(x.fecha)}</small>`;
  S.entObs ??= new Set();
  const fila = it => { const x = respEnt(e, it.c), es = x && entEst(x.estado), id = esc(it.c), mal = x && x.estado !== "ok", abierto = mal || S.entObs.has(e.id + "__" + it.c);
    const sel = `<select data-ents="${id}" ${dis}>${mal ? "" : `<option value="">Elija la observación…</option>`}${ENT_EST.slice(1).map(([v, t]) => `<option value="${v}" ${x?.estado === v ? "selected" : ""}>${t}</option>`).join("")}</select>`;
    const obs = abierto ? `<div class="ent-obs">${sel}${mal && x.estado === "cantidad" ? `<label>Llegó <input type="number" min="0" step="1" value="${x.q ?? ""}" data-entq="${id}" ${dis}></label>` : ""}${mal ? `<input type="text" maxlength="150" placeholder="${x.estado === "otro" ? "Describa el problema" : "Detalle (opcional)"}" value="${esc(x.nota || "")}" data-entn="${id}" ${dis}>` : ""}${!mal && puede ? `<button type="button" class="ent-x" data-entobs="${id}" title="Cancelar">✕</button>` : ""}</div>` : "";
    const rev = !x ? (puede ? `<button type="button" class="ent-ck" data-entok="${id}" title="Conforme">✔</button><button type="button" class="ent-ob${abierto ? " act" : ""}" data-entobs="${id}">Observar</button>` : `<span class="ent-badge sin">Sin revisar</span>`)
      : x.estado === "ok" ? `<button type="button" class="ent-badge ok" ${puede ? `data-entobs="${id}" title="Clic si encontró un problema"` : "disabled"}>✔ Conforme</button>`
      : `<span class="ent-badge ${es?.[2] === "rojo" ? "rojo" : "amb"}">⚠ ${esc((es?.[1] || x.estado).replace(/ \(.*\)/, ""))}</span>${puede ? `<button type="button" class="ent-ck sm" data-entok="${id}" title="Sí está conforme">✔</button>` : ""}`;
    return `<tr class="${x ? (mal ? "ent-mal" : "ent-ok") : ""}"><td><div class="ent-med"><span class="ent-cod">${id}</span><div><b>${esc(it.n)}</b><small>${esc(it.l || "")}</small></div></div></td>
      <td class="c"><span class="ent-q">${nf(it.q)}</span></td><td><div class="ent-rev">${rev}${x ? `<small class="ent-quien">${esc(x.porNombre || "")} · ${fFecha(x.fecha)}</small>` : ""}${x && admin && !S.prev ? `<button type="button" class="ent-x" data-entborra="${id}" title="Borrar esta revisión (queda sin revisar)">↺</button>` : ""}</div>${obs}</td></tr>`; };
  const fv = admin ? S.entVer || "" : "", verEnt = (e.items || []).filter(it => { const x = respEnt(e, it.c);
    return !fv || (fv === "obs" ? x && x.estado !== "ok" : fv === "ok" ? x?.estado === "ok" : fv === "sin" ? !x : x?.estado === fv); });
  // otras observaciones: lo que llegó sin estar en la lista u observaciones generales
  const otras = [...S.entResp.entries()].filter(([, d]) => d.ent === e.id && d.x && !d.anulado).sort((a, b) => (a[1].fecha || "").localeCompare(b[1].fecha || ""));
  box.innerHTML = `<div class="ent-cab"><h2>${esc(corto(e.suc))}${e.tipo ? ` · <span class="tag m-sobre">${esc(e.tipo)}</span>` : ""} · entrega del ${fDia(e.fecha)}</h2>
      <div class="ent-prog"><small>${nf(r.rev)} de ${nf(r.n)} revisados${r.prob ? ` · <b class="rojo-t">${nf(r.prob)} con observación</b>` : ""}</small><span class="ent-barra"><i style="width:${pct}%"></i></span></div>
      ${admin ? `<label class="filtro ent-ver">Mostrar <select id="entVer">${[["", "Todos"], ["obs", "Con observación (no conformes)"], ["ok", "Conformes"], ["sin", "Sin revisar"], ...ENT_EST.slice(1)].map(([v, t]) => `<option value="${v}" ${fv === v ? "selected" : ""}>${v && v !== "obs" && v !== "ok" && v !== "sin" ? "· " : ""}${esc(t)}</option>`).join("")}</select></label>` : puede && r.rev < r.n ? `<div class="ent-conf"><button class="btn primario" type="button" id="entConfResto">✔ Dar conformidad al resto</button><small>Da conformidad a todos los productos que <b>no</b> fueron observados (${nf(r.n - r.rev)} pendientes).</small></div>` : ""}
      ${admin && r.rev ? `<button class="btn" type="button" id="entBorrarRev">↺ Borrar las revisiones</button>` : ""}<button class="btn" type="button" id="entXlsLista">⬇ Excel</button>${admin ? `<button class="btn" type="button" id="entBorrar">🗑 Quitar esta lista</button>` : ""}</div>
    <div class="tabla-wrap"><table class="tabla ent-tabla"><thead><tr><th>Medicamento</th><th class="c">Cantidad</th><th>Revisión</th></tr></thead><tbody>${verEnt.map(fila).join("") || `<tr><td colspan="3" class="muted">No hay productos con este filtro.</td></tr>`}</tbody></table></div>
    <div class="ent-otras"><h3>📝 Otras observaciones</h3><p class="muted">Si llegó un producto que no estaba en la lista (no estaba previsto su envío) o tiene una observación general de esta entrega, anótela aquí.</p>
      ${otras.length ? `<ul class="ent-olist">${otras.map(([k, d]) => `<li><span class="ent-badge ${d.x === "extra" ? "amb" : "sin"}">${d.x === "extra" ? "No estaba en la lista" : "Observación general"}</span>
        ${d.x === "extra" ? `${d.cod ? `<span class="ent-cod">${esc(d.cod)}</span>` : ""}<b>${esc(d.prod || "")}</b>${d.q ? ` · llegó <b>${nf(d.q)}</b>` : ""}` : ""}${d.nota ? ` <span>${d.x === "extra" ? "· " : ""}${esc(d.nota)}</span>` : ""}
        ${quien(d)}${puede && (admin || d.porUid === S.perfil?.uid) ? `<button type="button" class="ab-x" data-entanula="${esc(k)}" title="Quitar">✕</button>` : ""}</li>`).join("")}</ul>` : ""}
      ${puede ? `<div class="ent-onuevo"><select id="entOTipo"><option value="extra">Llegó un producto que no estaba en la lista</option><option value="general">Observación general</option></select>
        <span class="ent-oprod"><input type="text" id="entOProd" list="entOLista" placeholder="Código o nombre del medicamento" autocomplete="off"><datalist id="entOLista"></datalist>
        <input type="number" id="entOQ" min="1" step="1" placeholder="Cant."></span>
        <input type="text" id="entONota" maxlength="200" placeholder="Comentario (por ejemplo: se queda en la sucursal, se devuelve…)">
        <button type="button" class="btn primario" id="entOAdd">Agregar</button></div>` : ""}</div>`;
}
async function guardarRespEnt(e, c, cambios) {
  if (S.prev) return toast(PREVIA.message);
  const ant = respEnt(e, c) || {}, d = { ent: e.id, suc: e.suc, dia: e.fecha, cod: c, estado: ant.estado || "ok", q: ant.q ?? null, nota: ant.nota || "", ...cambios,
    porUid: S.perfil.uid, porNombre: S.perfil.nombre || S.perfil.usuario, fecha: new Date().toISOString() };
  S.entResp.set(e.id + "__" + c, d); pintarEnt();
  try { await setDoc(doc(db, "entrega_resp", e.id + "__" + c), d); } catch (x) { avisar(x); }
}
const entActual = () => S.ent?.find(x => x.id === S.entSel);
$("vEnt").addEventListener("click", async ev => {
  const card = ev.target.closest("[data-ent]"); if (card) { S.entSel = card.dataset.ent; pintarEnt(); $("entDet").scrollIntoView({ behavior: "smooth", block: "start" }); return; }
  const e = entActual(); if (!e) return;
  const ob = ev.target.closest("[data-entobs]");
  if (ob) { S.entObs ??= new Set(); const k = e.id + "__" + ob.dataset.entobs; S.entObs.has(k) ? S.entObs.delete(k) : S.entObs.add(k); pintarEnt();
    if (S.entObs.has(k)) $("entDet").querySelector(`[data-ents="${ob.dataset.entobs}"]`)?.focus(); return; }
  const ok = ev.target.closest("[data-entok]"); if (ok) { S.entObs?.delete(e.id + "__" + ok.dataset.entok); return guardarRespEnt(e, ok.dataset.entok, { estado: "ok", q: null, nota: "" }); }
  if (ev.target.closest("#entConfResto")) {
    if (S.prev) return toast(PREVIA.message);
    const abiertos = (e.items || []).filter(it => !respEnt(e, it.c) && S.entObs?.has(e.id + "__" + it.c));
    if (abiertos.length) return toast(`Primero elija la observación de ${abiertos.map(it => it.c).join(", ")} (o ciérrela con ✕).`);
    const pend = (e.items || []).filter(it => !respEnt(e, it.c)); if (!pend.length) return;
    if (!confirm(`¿Dar conformidad a los ${pend.length} productos que no fueron observados?\n\nRevise antes que todos los productos con problema ya estén observados.`)) return;
    const quien = { porUid: S.perfil.uid, porNombre: S.perfil.nombre || S.perfil.usuario, fecha: new Date().toISOString() };
    try { for (let i = 0; i < pend.length; i += 400) { const lote = writeBatch(db);
      for (const it of pend.slice(i, i + 400)) { const d = { ent: e.id, suc: e.suc, dia: e.fecha, cod: it.c, estado: "ok", q: null, nota: "", ...quien }; lote.set(doc(db, "entrega_resp", e.id + "__" + it.c), d); S.entResp.set(e.id + "__" + it.c, d); }
      await lote.commit(); } pintarEnt(); toast("Conformidad registrada"); } catch (x) { avisar(x); }
    return; }
  const bo = ev.target.closest("[data-entborra]");
  if (bo) { const k = e.id + "__" + bo.dataset.entborra; try { await deleteDoc(doc(db, "entrega_resp", k)); S.entResp.delete(k); pintarEnt(); } catch (x) { avisar(x); } return; }
  if (ev.target.closest("#entBorrarRev")) {
    const ks = [...S.entResp.entries()].filter(([, d]) => d.ent === e.id).map(([k]) => k);
    if (!ks.length || !confirm(`¿Borrar las ${ks.length} revisiones y observaciones de ${corto(e.suc)} del ${fDia(e.fecha)}? La lista queda sin revisar.`)) return;
    try { for (let i = 0; i < ks.length; i += 400) { const lote = writeBatch(db); ks.slice(i, i + 400).forEach(k => lote.delete(doc(db, "entrega_resp", k))); await lote.commit(); }
      ks.forEach(k => S.entResp.delete(k)); pintarEnt(); toast("Revisiones borradas"); } catch (x) { avisar(x); }
    return; }
  const an = ev.target.closest("[data-entanula]");
  if (an) { const d = S.entResp.get(an.dataset.entanula); if (!d || !confirm("¿Quitar esta observación?")) return;
    if (esAdmin()) { try { await deleteDoc(doc(db, "entrega_resp", an.dataset.entanula)); S.entResp.delete(an.dataset.entanula); pintarEnt(); } catch (x) { avisar(x); } return; }
    const n = { ...d, anulado: true, porUid: S.perfil.uid, porNombre: S.perfil.nombre || S.perfil.usuario, fecha: new Date().toISOString() };
    S.entResp.set(an.dataset.entanula, n); pintarEnt(); try { await setDoc(doc(db, "entrega_resp", an.dataset.entanula), n); } catch (x) { avisar(x); } return; }
  if (ev.target.closest("#entOAdd")) {
    if (S.prev) return toast(PREVIA.message);
    const tipo = $("entOTipo").value, txt = $("entOProd").value.trim(), nota = $("entONota").value.trim().slice(0, 200), q = Math.max(0, Math.round(+$("entOQ").value || 0));
    let cod = "", prod = "";
    if (tipo === "extra") { if (!txt) return toast("Escriba el código o el nombre del medicamento que llegó.");
      const m = txt.match(/^(\d{4,6})\b/), p = m && S.catIdx.get(m[1].padStart(5, "0"));
      cod = m ? m[1].padStart(5, "0") : ""; prod = p ? p.n : txt.replace(/^\d{4,6}\s*·\s*/, ""); }
    else if (!nota) return toast("Escriba la observación.");
    const id = `${e.id}__X${Date.now().toString(36)}`, d = { ent: e.id, suc: e.suc, dia: e.fecha, cod, prod, x: tipo, estado: "otro", q: tipo === "extra" && q ? q : null, nota,
      porUid: S.perfil.uid, porNombre: S.perfil.nombre || S.perfil.usuario, fecha: new Date().toISOString() };
    S.entResp.set(id, d); pintarEnt();
    try { await setDoc(doc(db, "entrega_resp", id), d); toast("Observación guardada"); } catch (x) { avisar(x); }
    return; }
  if (ev.target.closest("#entXlsLista")) return excelDe((e.items || []).map(it => ({ "Código": it.c, Medicamento: it.n, Laboratorio: it.l || "", Cantidad: it.q })),
    "Entrega", `entrega_${corto(e.suc).toLowerCase().replace(/\W+/g, "_")}_${e.fecha.split("-").reverse().join("-")}`, false);
  if (ev.target.closest("#entBorrar")) { if (!confirm(`¿Quitar la lista de ${corto(e.suc)} del ${fDia(e.fecha)}? La sucursal dejará de verla.`)) return; try { await deleteDoc(doc(db, "entregas", e.id)); S.entSel = ""; } catch (x) { avisar(x); } }
});
$("vEnt").addEventListener("change", ev => {
  if (ev.target.id === "entVer") { S.entVer = ev.target.value; return pintarEnt(); }
  const e = entActual(); if (!e) return;
  const s = ev.target.closest("[data-ents]"); if (s && s.value) S.entObs?.delete(e.id + "__" + s.dataset.ents); if (s && s.value) return guardarRespEnt(e, s.dataset.ents, { estado: s.value });
  const q = ev.target.closest("[data-entq]"); if (q) return guardarRespEnt(e, q.dataset.entq, { q: q.value === "" ? null : Math.max(0, Math.round(+q.value)) });
  const n = ev.target.closest("[data-entn]"); if (n) return guardarRespEnt(e, n.dataset.entn, { nota: n.value.trim().slice(0, 150) });
});
$("vEnt").addEventListener("input", ev => {
  if (ev.target.id !== "entOProd") return; const t = ev.target.value.trim(); if (t.length < 3 || /·/.test(t)) return;
  $("entOLista").innerHTML = buscarCat(t).map(p => `<option value="${esc(p.c + " · " + p.n)}">`).join("");
});
$("vEnt").addEventListener("change", ev => { if (ev.target.id === "entOTipo") document.querySelector(".ent-oprod")?.toggleAttribute("hidden", ev.target.value !== "extra"); });
$("entSuc").addEventListener("change", e => { S.entSuc = e.target.value; S.entSel = ""; pintarEnt(); });
// Excel de observaciones (Abastecimiento): todo lo que no llegó bien, de la sucursal elegida (o todas)
$("entXls").addEventListener("click", () => {
  const filas = [];
  for (const e of (S.ent || []).filter(x => !S.entSuc || x.suc === S.entSuc)) for (const it of e.items || []) { const x = respEnt(e, it.c); if (!x || x.estado === "ok") continue;
    filas.push({ Sucursal: corto(e.suc), "Fecha de entrega": fDia(e.fecha), "Código": it.c, Medicamento: it.n, Laboratorio: it.l || "", "Cantidad enviada": it.q, "Observación": entEst(x.estado)?.[1] || x.estado, "Cantidad que llegó": x.q ?? "", Detalle: x.nota || "", "Revisó": x.porNombre || "", "Fecha de revisión": fFecha(x.fecha) }); }
  for (const d of S.entResp.values()) { if (!d.x || d.anulado) continue; const e = (S.ent || []).find(x => x.id === d.ent); if (!e || (S.entSuc && e.suc !== S.entSuc)) continue;
    filas.push({ Sucursal: corto(e.suc), "Fecha de entrega": fDia(e.fecha), "Código": d.cod || "", Medicamento: d.prod || "", Laboratorio: "", "Cantidad enviada": "", "Observación": d.x === "extra" ? "Llegó sin estar en la lista" : "Observación general", "Cantidad que llegó": d.q ?? "", Detalle: d.nota || "", "Revisó": d.porNombre || "", "Fecha de revisión": fFecha(d.fecha) }); }
  if (!filas.length) return toast("No hay observaciones.");
  excelDe(filas, "Observaciones", "recepcion_observaciones" + (S.entSuc ? "_" + corto(S.entSuc).toLowerCase() : ""));
});
// subir listas: Excel con Código, Medicamento, Laboratorio y «Se atenderá» (o Cantidad); sucursal y fecha del nombre del archivo
// la sucursal que aparece en el nombre del archivo (la coincidencia más larga: «ParraReal» es PARRA REAL, «Parra» es PARRA, «Tambo» es MCDO. TAMBO)
const sucDeNombre = t => { const k = norm(t).replace(/\.XLSX?$/, "").replace(/[^A-Z]/g, ""); if (!k) return ""; let mejor = "", largo = 0;
  for (const f of FARMACIAS.filter(f => /^ALMACEN /.test(f))) {
    const cand = [corto(f), f.replace(/^ALMACEN /, ""), ...norm(corto(f)).split(/[^A-Z]+/).filter(w => w.length >= 4)].map(x => norm(x).replace(/[^A-Z]/g, ""));
    for (const c of cand) if (c && k.includes(c) && c.length > largo) { mejor = f; largo = c.length; } }
  return mejor; };
const fechaDeNombre = t => { const m = String(t).match(/(\d{1,2})[-_.](\d{1,2})[-_.](\d{2,4})/);
  if (!m) { const d = String(t).match(/(?:^|\D)(\d{1,2})[-_.](\d{1,2})(?!\d)/); // «Pañales_19-12»: día y mes, año actual
    return d && +d[2] >= 1 && +d[2] <= 12 && +d[1] >= 1 && +d[1] <= 31 ? `${hoyISO().slice(0, 4)}-${d[2].padStart(2, "0")}-${d[1].padStart(2, "0")}` : hoyISO(); } const a = m[3].length === 2 ? "20" + m[3] : m[3]; return `${a}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`; };
// una lista puede traer la columna «Sucursal» (p. ej. pañales: todas las sucursales en un solo Excel): se parte en una lista por sucursal
async function leerListasEnt(archivos, tipo) {
  try { XLSX ??= await import("https://cdn.jsdelivr.net/npm/xlsx@0.18.5/+esm"); } catch { toast("No se pudo leer el Excel. Revisa tu internet."); return null; }
  const out = [];
  for (const a of archivos) {
    try {
      const wb = XLSX.read(await a.arrayBuffer()), ws = wb.Sheets[wb.SheetNames[0]], filas = XLSX.utils.sheet_to_json(ws, { header: 1, defval: "", raw: false });
      const iCab = filas.findIndex(f => f.some(v => /^C[OÓ]DIGO$/i.test(String(v).trim()))); if (iCab < 0) { out.push({ archivo: a.name, error: "no tiene la columna «Código»" }); continue; }
      const cab = filas[iCab].map(v => norm(String(v).trim())), col = re => cab.findIndex(h => re.test(h));
      const iC = col(/^CODIGO$/), iN = col(/MEDICAMENTO|PRODUCTO|DESCRIPCION/), iL = col(/^LABORATORIO$/), iQ = col(/SE ATENDERA|CANTIDAD|ENVIAR|PEDIR/), iS = col(/^(SUCURSAL|FARMACIA|ALMACEN)$/);
      if (iQ < 0) { out.push({ archivo: a.name, error: "no tiene la columna «Se atenderá» o «Cantidad»" }); continue; }
      if (tipo && iS < 0) { out.push({ archivo: a.name, error: "no tiene la columna «Sucursal» (para pañales el Excel trae todas las sucursales juntas)" }); continue; }
      const items = filas.slice(iCab + 1).map(f => ({ c: String(f[iC] ?? "").trim(), n: String(f[iN] ?? "").trim(), l: iL >= 0 ? String(f[iL] ?? "").trim() : "", q: +String(f[iQ] ?? "").replace(",", ".") || 0, s: iS >= 0 ? String(f[iS] ?? "").trim() : "" }))
        .filter(x => /^\d+$/.test(x.c) && x.q > 0).map(x => ({ ...x, c: x.c.padStart(5, "0") }));
      const fecha = fechaDeNombre(a.name);
      if (iS < 0) { out.push({ archivo: a.name, suc: sucDeNombre(a.name) || sucDeNombre(wb.SheetNames[0]), fecha, tipo, items: unirItems(items.map(({ s, ...x }) => x)) }); continue; }
      // una lista por cada sucursal del Excel (en el orden en que aparecen)
      const grupos = new Map();
      for (const { s, ...x } of items) { if (!grupos.has(s)) grupos.set(s, []); grupos.get(s).push(x); }
      for (const [s, l] of grupos) out.push({ archivo: a.name, origen: s || "(sin sucursal)", suc: s ? sucDeNombre(s) : "", fecha, tipo, items: unirItems(l) });
    } catch (x) { out.push({ archivo: a.name, error: "no se pudo leer (" + (x.message || x) + ")" }); }
  }
  return out;
}
async function subirListasEnt(ev, tipo) {
  const archivos = [...ev.target.files]; ev.target.value = ""; if (!archivos.length) return;
  const l = await leerListasEnt(archivos, tipo); if (!l) return;
  S.entNuevas = l;
  const ops = FARMACIAS.filter(f => /^ALMACEN /.test(f)).map(f => `<option value="${esc(f)}">${esc(corto(f))}</option>`).join("");
  $("entDlgTit").textContent = tipo ? `⬆ Subir ${tipo.toLowerCase()} (todas las sucursales)` : "⬆ Subir listas de entrega";
  $("entDlgAyuda").textContent = tipo ? `Cada sucursal del Excel se publica como una lista aparte de ${tipo.toLowerCase()}: a cada una le aparece solo lo suyo. Revise la sucursal y la fecha (la fecha se saca del nombre, por ejemplo «Pañales_19-12»).`
    : "Revise la sucursal y la fecha de cada archivo (se sacan del nombre, por ejemplo «Huancas_14-11-26»). Si el Excel trae la columna «Sucursal», sale una lista por cada sucursal.";
  $("entDlgLista").innerHTML = S.entNuevas.map((x, k) => x.error ? `<p class="rojo-t">✘ ${esc(x.archivo)}: ${esc(x.error)}</p>`
    : `<div class="ent-sube"><b>${x.origen != null ? esc(x.origen) + ` <small class="muted">(${esc(x.archivo)})</small>` : esc(x.archivo)}</b>${x.tipo ? ` · <span class="tag m-sobre">${esc(x.tipo)}</span>` : ""} · ${nf(x.items.length)} productos · ${nf(x.items.reduce((t, i) => t + (+i.q || 0), 0))} unidades${x.origen != null && !x.suc ? ` · <span class="rojo-t">elija la sucursal</span>` : ""}<div class="filtros"><label class="filtro">Sucursal <select data-entsuc="${k}"><option value="">Elija…</option>${ops}</select></label><label class="filtro">Fecha de entrega <input type="date" min="2020-01-01" max="2100-12-31" value="${x.fecha}" data-entfe="${k}"></label></div></div>`).join("");
  S.entNuevas.forEach((x, k) => { const s = $("entDlgLista").querySelector(`[data-entsuc="${k}"]`); if (s) s.value = x.suc || ""; });
  msg("entDlgMsg", ""); $("entDlg").showModal();
}
$("entArch").addEventListener("change", ev => subirListasEnt(ev, ""));
$("entArchP").addEventListener("change", ev => subirListasEnt(ev, "Pañales"));
$("entDlg").addEventListener("change", ev => { const s = ev.target.closest("[data-entsuc]"), f = ev.target.closest("[data-entfe]");
  if (s) S.entNuevas[+s.dataset.entsuc].suc = s.value; if (f) S.entNuevas[+f.dataset.entfe].fecha = f.value; });
$("entDlg").addEventListener("click", async ev => {
  if (ev.target.closest("[data-cerrar-dlg]") || ev.target === $("entDlg")) return $("entDlg").close();
  if (!ev.target.closest("#entGuardar")) return;
  const ok = (S.entNuevas || []).filter(x => !x.error && x.items.length);
  if (!ok.length) return msg("entDlgMsg", "No hay listas válidas para publicar.", true);
  if (ok.some(x => !x.suc || !/^\d{4}-\d{2}-\d{2}$/.test(x.fecha || ""))) return msg("entDlgMsg", "Elija la sucursal y la fecha de cada archivo.", true);
  // dos listas del mismo Excel a la misma sucursal y fecha: se juntan en una sola
  const jun = new Map(); for (const x of ok) { const k = x.suc + "|" + x.fecha + "|" + (x.tipo || "") + "|" + x.archivo, y = jun.get(k); if (y) y.items = unirItems([...y.items, ...x.items]); else jun.set(k, { ...x, items: [...x.items] }); }
  ok.length = 0; ok.push(...jun.values());
  try {
    for (const x of ok) { const id = `${x.suc.replace(/\W+/g, "_")}__${x.fecha}${x.tipo ? "__" + norm(x.tipo).replace(/\W+/g, "") : ""}__${Date.now().toString(36)}`;
      await setDoc(doc(db, "entregas", id), { suc: x.suc, fecha: x.fecha, items: x.items, archivo: x.archivo, ...(x.tipo ? { tipo: x.tipo } : {}), porNombre: S.perfil.nombre || S.perfil.usuario, creado: new Date().toISOString() }); }
    $("entDlg").close(); toast(`Publicadas ${ok.length} lista${ok.length === 1 ? "" : "s"} a las sucursales`);
  } catch (x) { msg("entDlgMsg", textoError(x), true); }
});

/* ===================== REPOSICIÓN POR REPORTES =====================
   Lee el reporte «Reposición Ventas» del sistema (.XLS): Producto, C-Lab, Stk-E, Stk-F, StkMin, Cant-E, Cant-F, P.V.F, Parcial,
   C-Alterno (código), agrupado por «Laboratorio :». El de droguería da su stock (y el StkMin = stock de todas las sucursales);
   el de cada sucursal, su venta en los días filtrados y su stock. Se calcula lo que se le debe atender a cada sucursal. */
S.rp = { sucs: [], suc: "", q: "", det: false };
const rpNum = v => { const x = String(v ?? "").trim().replace(/,/g, ""); return x === "" ? 0 : +x || 0; };
const rpDia = t => { const m = String(t).match(/(\d{2})-(\d{2})-(\d{4})/); return m ? new Date(+m[3], m[2] - 1, +m[1]) : null; };
function leerReporte(filas, archivo) {
  const txt = v => String(v ?? "").trim();
  const iCab = filas.findIndex(f => f.some(v => txt(v) === "Producto") && f.some(v => /C-Alterno/i.test(txt(v))));
  if (iCab < 0) throw new Error("no es un reporte «Reposición Ventas» (no tiene las columnas Producto … C-Alterno)");
  const cab = filas[iCab].map(txt), col = n => cab.findIndex(h => h.toUpperCase() === n.toUpperCase());
  const C = { lab: col("C-Lab"), se: col("Stk-E"), sf: col("Stk-F"), smin: col("StkMin"), ce: col("Cant-E"), cf: col("Cant-F"), pvf: col("P.V.F"), par: col("Parcial"), cod: col("C-Alterno") };
  // el valor puede caer en la celda de al lado (celdas combinadas del reporte)
  const val = (f, j) => j < 0 ? "" : txt(f[j]) !== "" ? txt(f[j]) : txt(f[j + 1]) !== "" && !cab[j + 1] ? txt(f[j + 1]) : txt(f[j - 1]) !== "" && !cab[j - 1] ? txt(f[j - 1]) : "";
  let est = "", desde = null, hasta = null, lab = "";
  for (const f of filas.slice(0, iCab)) for (const v of f) { const t = txt(v);
    if (/^Establecimiento\s*:/i.test(t)) est = t.replace(/^Establecimiento\s*:\s*/i, "");
    const m = t.match(/Desde\s+Fecha:\s*(\S+)\s+Hasta\s+Fecha:\s*(\S+)/i); if (m) { desde = rpDia(m[1]); hasta = rpDia(m[2]); } }
  const items = [], sinCod = [];
  for (const f of filas.slice(iCab + 1)) {
    const a = txt(f[0]); if (!a || a === "Producto") continue;
    if (/^Laboratorio\s*:/i.test(a)) { lab = f.slice(1).map(txt).find(Boolean) || lab; continue; }
    if (/^\*+\s*(Sub-)?Total|^Total Registros/i.test(a)) continue;   // (no «TOTAL» a secas: hay productos como «SIMILAC TOTAL…»)
    if (val(f, C.se) === "" && val(f, C.ce) === "") continue;
    const it = { n: a, lab, sig: val(f, C.lab), se: rpNum(val(f, C.se)), sf: rpNum(val(f, C.sf)), smin: rpNum(val(f, C.smin)), ce: rpNum(val(f, C.ce)), cf: rpNum(val(f, C.cf)),
      pvf: rpNum(val(f, C.pvf)), par: rpNum(val(f, C.par)), c: val(f, C.cod).replace(/\.0$/, "") };
    if (/^\d+$/.test(it.c)) it.c = it.c.padStart(5, "0");
    (it.c ? items : sinCod).push(it);
  }
  const dias = desde && hasta ? Math.round((hasta - desde) / 864e5) + 1 : null;
  return { archivo, est, desde, hasta, dias, items, sinCod, esDrog: /DROGUER/i.test(est), suc: sucDeNombre(est) || sucDeNombre(archivo) || "" };
}
async function rpLeerArchivo(a) {
  if (/\.txt$/i.test(a.name)) return leerReporteTxt(new TextDecoder("windows-1252").decode(await a.arrayBuffer()), a.name);
  XLSX ??= await import("https://cdn.jsdelivr.net/npm/xlsx@0.18.5/+esm");
  const wb = XLSX.read(await a.arrayBuffer()), ws = wb.Sheets[wb.SheetNames[0]];
  return leerReporte(XLSX.utils.sheet_to_json(ws, { header: 1, defval: "", raw: false }), a.name);
}
// Reporte en TEXTO (separado por tabulaciones): codpro, despro, codlab, cant_e, cant_m (lo vendido), stkalm, stkalm_m (stock),
// stkfra (fraccionero), precio, deslab… No trae sucursal ni fechas: salen del NOMBRE del archivo («Ortega__1_al_21-11.TXT»).
function fechasDeNombre(t) {
  const y = new Date().getFullYear(), m = String(t).match(/(\d{1,2})(?:[-.](\d{1,2}))?(?:[-.](\d{2,4}))?[_\s-]*al[_\s-]*(\d{1,2})[-.](\d{1,2})(?:[-.](\d{2,4}))?/i);
  if (!m) return { desde: null, hasta: null };
  const ano = v => !v ? y : v.length === 2 ? 2000 + +v : +v, mh = +m[5], ah = ano(m[6]);
  const hasta = new Date(ah, mh - 1, +m[4]), md = m[2] ? +m[2] : mh, desde = new Date(m[3] ? ano(m[3]) : md > mh ? ah - 1 : ah, md - 1, +m[1]);
  return { desde, hasta };
}
function leerReporteTxt(txt, archivo) {
  const L = txt.split(/\r?\n/).filter(l => l.trim()), h = (L[0] || "").split("\t").map(x => x.trim().toLowerCase()), i = n => h.indexOf(n);
  if (i("codpro") < 0 || i("cant_e") < 0 || i("stkalm") < 0) throw new Error("no es el reporte de reposición en texto (faltan las columnas codpro, cant_e, stkalm…)");
  const items = [], sinCod = [];
  for (const l of L.slice(1)) { const c = l.split("\t"), v = k => i(k) >= 0 ? String(c[i(k)] ?? "").trim() : "";
    let cod = v("codpro"); const it = { n: v("despro"), lab: v("deslab") || v("codlab"), sig: v("codlab"), ce: rpNum(v("cant_e")), cf: rpNum(v("cant_m")),
      se: rpNum(v("stkalm")), sf: rpNum(v("stkalm_m")), smin: rpNum(v("stkmin")), pvf: rpNum(v("precio")), fr: Math.max(1, rpNum(v("stkfra")) || 1) };
    it.par = (it.ce + it.cf / it.fr) * it.pvf;
    if (/^\d+$/.test(cod)) cod = cod.padStart(5, "0"); it.c = cod;
    if (!it.n && !cod) continue; (cod ? items : sinCod).push(it); }
  const { desde, hasta } = fechasDeNombre(archivo.replace(/^[0-9a-f]{8}-/, "")), suc = sucDeNombre(archivo.replace(/^[0-9a-f]{8}-/, ""));
  return { archivo, est: suc ? nombreFarm(suc) : archivo, desde, hasta, dias: desde && hasta ? Math.round((hasta - desde) / 864e5) + 1 : null, items, sinCod, esDrog: false, suc };
}
function rpFracc(reps) {
  const fr = new Map();
  for (const r of reps) for (const it of r.items) if (it.fr > 0) fr.set(it.c, it.fr);   // el reporte en texto ya trae el fraccionero
  for (const r of reps) for (const it of r.items) if (!fr.has(it.c) && it.cf > 0 && it.pvf > 0.05) { const q = it.par / it.pvf - it.ce; if (q > 1e-6) { const x = Math.round(it.cf / q); if (x > 0) fr.set(it.c, x); } }
  return (c, n) => fr.get(c) || +(String(n).match(/X\s*(\d+)\s*(?:TAB|COM|CAP|CAPS|GRAG|AMP|SOB|SCH|UND|UDS|CPR|COMP|TB|TABS|SOBRES|PERLAS|OVULOS|PARCHES)/i)?.[1] || 0) || null;
}
function rpCalcular() {
  // SOLO con el reporte de la sucursal: lo que vendió en los días del reporte − lo que tiene ahora = lo que se le entrega
  // (tiene 4 y vendió 10 → 6). No se usa ninguna otra información.
  const R = S.rp, pedidos = [], rfR = new Set((S.rf?.res || []).map(y => y.r));
  for (const r of R.sucs) {
    const frDe = rpFracc([r]), dias = r.dias || 0;
    // UNA SOLA LISTA: si esta sucursal ya está en el «Reporte final», lo que se entrega es exactamente lo que dice ahí
    // (con lo que usted escribió ahí o en «Comparar con mi Excel», y lo añadido a mano hasta que le llegue)
    if (rfR.has(r)) { for (const y of S.rf.res) { if (y.r !== r) continue; const q = rfQf(y); if (!(q > 0)) continue;
        pedidos.push({ r, it: { c: y.c, n: y.n, lab: y.l }, qRep: y.qr || 0, q, at: q, el: S.rpEleg?.get(rfKey(y)) || null, venta: y.venta || 0, stock: y.stock || 0, fr: null, dias }); }
      continue; }
    for (const it of r.items) {
      const fr = frDe(it.c, it.n), venta = it.ce + (fr ? it.cf / fr : 0), stock = it.se + (fr ? it.sf / fr : 0);
      const q = redPed(venta - stock);
      // si en «Comparar con mi Excel» se eligió otra cantidad para este producto, se entrega la elegida
      const el = S.rpEleg?.get(rpElKey(r, it.c)), qf = el ? el.q : q;
      if (qf > 0) pedidos.push({ r, it, qRep: q, q: qf, at: qf, el, venta, stock, fr, dias });
    }
    // añadidos desde «Solo en su Excel» que no están en el reporte de la sucursal
    const pre = rpElKey(r, ""), ya = new Set(r.items.map(it => it.c));
    for (const [k, el] of S.rpEleg || []) { if (!k.startsWith(pre) || !(el.q > 0)) continue; const c = k.slice(pre.length); if (ya.has(c)) continue;
      const e = rpCmpDe(r)?.items.get(c); pedidos.push({ r, it: { c, n: e?.n || el.n || c, lab: e?.l || el.l || "" }, qRep: 0, q: el.q, at: el.q, el, venta: 0, stock: 0, fr: null, dias }); }
  }
  R.res = pedidos;
}
const rpNomSuc0 = r => r.esDrog ? r.est : r.suc ? corto(r.suc) : r.est || r.archivo;
const rpNomSuc = r => { const n = rpNomSuc0(r), dd = d => d ? `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}` : "?";
  return r && [...S.rp.sucs, ...(S.rp.arch || [])].filter(x => x !== r && rpNomSuc0(x) === n).length ? `${n} (${dd(r.desde)}–${dd(r.hasta)})` : n; };
function pintarRep() {
  if (!S.auxMap) cargarAux();   // auxiliar de cada producto (para la columna y el Excel por hojas)
  const R = S.rp, fD = d => d ? d.toLocaleDateString("es-PE") : "?";
  const fila = (r, arch) => `<span class="${arch ? "rp-archivado" : ""}"><b>${esc(rpNomSuc(r))}</b> · ${fD(r.desde)} al ${fD(r.hasta)} (${r.dias || "?"} días) ${arch ? "" : `<button type="button" class="btn sm rp-fe" data-rpfe="${esc(r.id || r.archivo)}" title="Corregir las fechas del reporte">📅 fechas</button> `}${!r.suc && !r.esDrog && r.id ? `<label class="rp-sinsuc">⚠ ¿De qué sucursal es? <select data-rpsucset="${esc(r.id)}"><option value="">Elegir…</option>${FARMACIAS.filter(f => /^ALMACEN /.test(f)).map(f => `<option value="${esc(f)}">${esc(corto(f))}</option>`).join("")}</select></label> ` : ""}· ${nf(r.items.length)} productos${r.subido ? ` <small class="muted">· guardado el ${new Date(r.subido).toLocaleString("es-PE", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}${r.porNombre ? " por " + esc(r.porNombre) : ""}</small>` : ""}
    <button type="button" class="btn sm" data-rparch="${esc(r.id || "")}" data-v="${arch ? "0" : "1"}" title="${arch ? "Volver a trabajar con este reporte" : "Guardarlo como terminado: sale de la lista pero no se borra (con sus decisiones y su Excel)"}">${arch ? "↩ Volver a trabajar" : "📦 Archivar"}</button> <button type="button" class="btn sm rp-borrar" data-rpborrar="${esc(r.id || "")}" title="Borrar TODO lo de ${esc(rpNomSuc0(r))} en este módulo: sus reportes, su Excel y sus decisiones">🗑 Eliminar todo de ${esc(rpNomSuc0(r))}</button>${!arch && rpAntDe(r) ? ` <button type="button" class="btn sm rp-ant" data-rpsep="${esc(r.id || "")}" title="Hay decisiones o un Excel de antes de subir este reporte: son del reporte anterior de esta sucursal">⚠ ${rpAntDe(r)} decisiones de un reporte anterior · separarlas</button>` : ""}</span>`;
  $("rpSucsTxt").innerHTML = (R.sucs.length ? R.sucs.map(r => fila(r, false)).join("<br>") : "Sin archivos") +
    ((R.arch || []).length ? `<br><button type="button" class="btn sm" data-rpverarch>${S.rpVerArch ? "▾" : "▸"} Archivados (${R.arch.length})</button>` + (S.rpVerArch ? "<br>" + R.arch.map(r => fila(r, true)).join("<br>") : "") : "");
  const avisos = [];
  for (const r of R.sucs) if (r.sinCod.length) avisos.push(`${rpNomSuc(r)}: ${r.sinCod.length} producto${r.sinCod.length === 1 ? "" : "s"} del reporte sin código: ${r.sinCod.map(x => x.n).join(", ")}.`);
  msg("rpMsg", avisos.join(" "), false);
  if (!R.sucs.length) { $("rpRes").innerHTML = ""; $("rpLista").hidden = true; pintarRpCmp(); return; }
  rpCalcular(); pintarRpCmp();
  $("rpRes").innerHTML = R.sucs.map(r => { const l = R.res.filter(p => p.r === r);
    return `<button type="button" class="card ent-card${R.suc === rpKey(r) ? " act" : ""}" data-rpsuc="${esc(rpKey(r))}"><b>${esc(rpNomSuc(r))}</b>
      <small>Entregar <b>${nf(l.length)}</b> productos · ${nf(l.reduce((a, p) => a + p.q, 0))} unidades</small></button>`; }).join("");
  $("rpLista").hidden = false;
  $("rpSuc").innerHTML = `<option value="">Todas</option>` + R.sucs.map(r => `<option value="${esc(rpKey(r))}">${esc(rpNomSuc(r))}</option>`).join(""); $("rpSuc").value = R.suc;
  const filas = rpFilas(), uno = R.suc || R.sucs.length === 1, det = R.det, n2 = v => nf(Math.round(v * 100) / 100);
  $("rpTit").textContent = `Lo que se va a entregar · ${nf(filas.length)} productos`;
  $("rpTabla").innerHTML = `<thead><tr>${uno ? "" : "<th>Sucursal</th>"}<th>Código</th><th>Medicamento</th><th>Laboratorio</th><th>Auxiliar</th><th class="der">Cantidad</th>${det ? `<th class="der">Vendió</th><th class="der">Stock</th>` : ""}</tr></thead><tbody>` +
    (filas.length ? filas.slice(0, 2000).map(p => `<tr>${uno ? "" : `<td><b>${esc(rpNomSuc(p.r))}</b></td>`}<td><code>${esc(p.it.c)}</code></td><td><a href="#" class="rp-fp" data-fichap="${esc(p.it.c)}" data-fichaf="${esc(p.r.suc || "")}" title="Ver la ficha: real vs. pronóstico y reparto por farmacia"><b>${esc(p.it.n)}</b></a></td><td>${esc(p.it.lab)}</td><td>${auxDe(p.it.c, p.it.lab) ? `<span class="chip azul">Aux. ${auxDe(p.it.c, p.it.lab)}</span>` : '<span class="muted">–</span>'}</td><td class="der"><b>${nf(p.q)}</b>${p.el ? ` <small class="muted" title="cantidad elegida en «Comparar con mi Excel» (${rpDeTxt(p.el.de)})">✎</small>` : ""}</td>
      ${det ? `<td class="der">${n2(p.venta)}</td><td class="der">${n2(p.stock)}</td>` : ""}</tr>`).join("")
      : `<tr class="vacia"><td colspan="8">Nada con estos filtros.</td></tr>`) + "</tbody>";
}
function rpFilas() {
  const R = S.rp, q = norm(R.q || "").trim();
  return (R.res || []).filter(p => (!R.suc || rpKey(p.r) === R.suc) && (!q || norm(`${p.it.c} ${p.it.n} ${p.it.lab}`).includes(q)))
    .sort((a, b) => rpNomSuc(a.r).localeCompare(rpNomSuc(b.r)) || a.it.lab.localeCompare(b.it.lab) || a.it.n.localeCompare(b.it.n));
}
// GUARDADO: cada reporte de sucursal (y su Excel para comparar) se guarda en proy_config/rp_… y se lee en vivo
const rpISO = d => d ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}` : "";
const rpId = r => r.id || r.k || "rp_" + norm(r.suc || r.est || r.archivo).replace(/[^A-Z0-9]+/g, "_");
const rpEmpacar = r => ({ tipo: "rp", k: r.k || "", archivado: !!r.archivado, archivo: r.archivo, est: r.est, suc: r.suc, desde: rpISO(r.desde), hasta: rpISO(r.hasta), dias: r.dias || 0,
  items: JSON.stringify(r.items.map(it => [it.c, it.n, it.lab, it.sig, it.se, it.sf, it.ce, it.cf, it.pvf, Math.round(it.par * 1000) / 1000, it.fr || 0])), sinCod: JSON.stringify(r.sinCod.map(it => it.n)),
  subido: new Date().toISOString(), porNombre: S.perfil?.nombre || S.perfil?.usuario || "" });
const rpDesempacar = d => { const f = t => t ? new Date(t + "T12:00:00") : null;
  return { k: d.k || "", archivado: !!d.archivado, archivo: d.archivo, est: d.est, suc: d.suc, desde: f(d.desde), hasta: f(d.hasta), dias: d.dias, subido: d.subido, porNombre: d.porNombre,
    items: JSON.parse(d.items || "[]").map(([c, n, lab, sig, se, sf, ce, cf, pvf, par, fr]) => ({ c, n, lab, sig, se, sf, ce, cf, pvf, par, ...(fr ? { fr } : {}) })), sinCod: JSON.parse(d.sinCod || "[]").map(n => ({ n })) }; };
function escucharRp() {
  if (S.rpSub) return; S.rpSub = true;
  S.subs.push(onSnapshot(query(collection(db, "proy_config"), where("tipo", "in", ["rp", "rpcmp", "rpel", "rpel2"])), sn => {
    const todos = sn.docs.filter(d => d.data().tipo === "rp").map(d => ({ ...rpDesempacar(d.data()), id: d.id })).sort((a, b) => String(b.subido || "").localeCompare(String(a.subido || "")));   // el último subido primero
    S.rp.sucs = todos.filter(r => !r.archivado); S.rp.arch = todos.filter(r => r.archivado);
    S.rpCmps = new Map(sn.docs.filter(d => d.data().tipo === "rpcmp").map(d => { const c = d.data();
      return [c.sk || c.suc || "", { id: d.id, subido: c.subido || "", archivo: c.archivo, suc: c.suc, items: new Map(JSON.parse(c.items || "[]").map(([cod, n, l, q]) => [cod, { c: cod, n, l, q }])) }]; }));
    // decisiones: el documento antiguo (todas juntas) y, encima, uno por reporte (rpel_…): el de cada reporte manda
    const el = sn.docs.find(d => d.data().tipo === "rpel")?.data(); let m; try { m = new Map(el ? JSON.parse(el.datos || "[]") : []); } catch { m = new Map(); }
    S.rpElegG = new Map();
    for (const d of sn.docs) { const x = d.data(); if (x.tipo !== "rpel2") continue; const g = x.g || "";
      for (const k of [...m.keys()]) if (rpGrupoEl(k) === g) m.delete(k);
      let l = []; try { l = JSON.parse(x.datos || "[]"); } catch {} for (const [k, v] of l) m.set(k, v); S.rpElegG.set(g, x.datos || "[]"); }
    S.rpEleg = m;
    if (S.vista === "vRep") pintarRep();
  }, e => { S.rpSub = false; msg("rpMsg", "No se pudieron leer los reportes guardados: " + textoError(e), true); }));
  S.subs.push(() => { S.rpSub = false; });
}
// período del reporte: el TXT no trae fechas, se preguntan (con lo que dice el nombre del archivo ya puesto)
function pedirFechasRp(r) {
  return new Promise(ok => {
    const dl = $("rpFeDlg"), iso = d => d ? rpISO(d) : "";
    $("rpFeTxt").innerHTML = `<b>${esc(rpNomSuc(r))}</b> · ${esc(r.archivo.replace(/^[0-9a-f]{8}-/, ""))} · ${nf(r.items.length)} productos. Ponga el período que filtró en el sistema (se usa para la venta por día y «Le dura»).`;
    $("rpFeD").value = iso(r.desde); $("rpFeH").value = iso(r.hasta); msg("rpFeMsg", "");
    const dias = () => { const d = $("rpFeD").value, h = $("rpFeH").value; $("rpFeDias").textContent = d && h && h >= d ? `${nf(Math.round((new Date(h) - new Date(d)) / 864e5) + 1)} días` : ""; };
    dias(); $("rpFeD").oninput = $("rpFeH").oninput = dias;
    let listo = false;
    $("rpFeOk").onclick = () => { const d = $("rpFeD").value, h = $("rpFeH").value;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !/^\d{4}-\d{2}-\d{2}$/.test(h) || h < d) return msg("rpFeMsg", "Ponga las dos fechas (la final no puede ser antes que la inicial).", true);
      listo = true; dl.close(); const de = new Date(d + "T12:00:00"), ha = new Date(h + "T12:00:00"); ok({ desde: de, hasta: ha, dias: Math.round((ha - de) / 864e5) + 1 }); };
    dl.onclose = () => { if (!listo) ok(null); };
    dl.onclick = e => { if (e.target.closest("[data-cerrar-dlg]") || e.target === dl) dl.close(); };
    dl.showModal();
  });
}
async function rpCargar(files) {
  msg("rpMsg", "Leyendo…");
  for (const a of files) {
    try { const r = await rpLeerArchivo(a);
      if (/\.txt$/i.test(a.name)) { const f = await pedirFechasRp(r); if (!f) { msg("rpMsg", `«${a.name}»: no se subió (faltan las fechas).`, true); continue; } Object.assign(r, f); }
      // cada reporte es un trabajo aparte: NO reemplaza al anterior de la misma sucursal (solo si es el mismo archivo otra vez)
      const mismo = [...S.rp.sucs, ...(S.rp.arch || [])].find(x => x.k && x.archivo === r.archivo && x.suc === r.suc && rpISO(x.desde) === rpISO(r.desde) && rpISO(x.hasta) === rpISO(r.hasta));   // el mismo archivo y el mismo período: se reemplaza
      r.k = mismo?.k || "rp_" + norm(r.suc || r.est || r.archivo).replace(/[^A-Z0-9]+/g, "_") + "_" + Date.now().toString(36); r.id = r.k;
      S.rp.sucs = S.rp.sucs.filter(x => x.id !== r.id); S.rp.sucs.push(r);
      if (!S.prev) await setDoc(doc(db, "proy_config", r.id), rpEmpacar(r));
      // ¿es el reporte anterior de esta sucursal? se le devuelven sus decisiones y su Excel (los que se separaron)
      const pa = "ANT:" + (r.suc || r.est || r.archivo) + "|", ant = [...S.rpEleg].filter(([k]) => k.startsWith(pa)), exA = S.rpCmps.get("ANT:" + (r.suc || r.est || r.archivo));
      if ((ant.length || exA) && confirm(`¿Este es el reporte ANTERIOR de ${rpNomSuc0(r)}? Se le devuelven ${ant.length} decisiones${exA ? " y su Excel (" + exA.archivo + ")" : ""} que se habían separado.`)) {
        for (const [k, v] of ant) { S.rpEleg.delete(k); S.rpEleg.set(r.k + "|" + k.slice(pa.length), v); }
        if (!S.prev) { await rpGuardarEleg();
          if (exA?.id) await setDoc(doc(db, "proy_config", exA.id), { sk: r.k }, { merge: true }); } }
    } catch (e) { msg("rpMsg", `«${a.name}»: ${e.message || e}`, true); return; }
  }
  pintarRep(); toast("Reporte guardado");
}
// corregir las fechas de un reporte ya guardado
$("rpSucsTxt").addEventListener("click", async e => { const b = e.target.closest("[data-rpfe]"); if (!b) return; e.preventDefault(); e.stopPropagation();
  const r = S.rp.sucs.find(x => (x.id || x.archivo) === b.dataset.rpfe); if (!r) return; const f = await pedirFechasRp(r); if (!f) return;
  Object.assign(r, f); pintarRep();
  if (!S.prev) try { await setDoc(doc(db, "proy_config", r.id || rpId(r)), { desde: rpISO(f.desde), hasta: rpISO(f.hasta), dias: f.dias }, { merge: true }); toast("Fechas guardadas"); } catch (x) { avisar(x); } });
// archivar (terminado: sale de la lista, no se borra) / volver a trabajar; ver los archivados; separar lo del reporte anterior
$("rpSucsTxt").addEventListener("click", async e => {
  if (e.target.closest("[data-rpverarch]")) { e.preventDefault(); e.stopPropagation(); S.rpVerArch = !S.rpVerArch; pintarRep(); return; }
  // ELIMINAR TODO de una sucursal en este módulo: sus reportes (activos y archivados), su Excel y sus decisiones (también las separadas)
  const bo = e.target.closest("[data-rpborrar]");
  if (bo) { e.preventDefault(); e.stopPropagation();
    const r0 = [...S.rp.sucs, ...(S.rp.arch || [])].find(x => x.id === bo.dataset.rpborrar); if (!r0) return;
    const nom = rpNomSuc0(r0), misma = x => (r0.suc ? x.suc === r0.suc : rpNomSuc0(x) === nom), reps = [...S.rp.sucs, ...(S.rp.arch || [])].filter(misma);
    const bases = new Set(); for (const x of reps) { bases.add(x.k || ""); bases.add(x.suc || x.est || x.archivo); } bases.delete("");
    const esMia = k => [...bases].some(b => k === b || k === "ANT:" + b), elKeys = [...S.rpEleg.keys()].filter(k => esMia(k.slice(0, k.lastIndexOf("|"))));
    const exs = [...S.rpCmps].filter(([k]) => esMia(k));
    if (!confirm(`¿Eliminar TODO lo de ${nom} en este módulo?\n· ${reps.length} reporte(s)\n· ${exs.length} Excel de comparación\n· ${elKeys.length} decisiones\nNo se puede deshacer. Después puede volver a subir el reporte de ${nom} desde cero.`)) return;
    if (S.prev) return toast("En vista previa no se borra nada.");
    try {
      for (const x of reps) await deleteDoc(doc(db, "proy_config", x.id || rpId(x)));
      for (const [, x] of exs) if (x.id) await deleteDoc(doc(db, "proy_config", x.id));
      for (const k of elKeys) S.rpEleg.delete(k);
      await rpGuardarEleg();
      S.rp.sucs = S.rp.sucs.filter(x => !misma(x)); S.rp.arch = (S.rp.arch || []).filter(x => !misma(x)); for (const [k] of exs) S.rpCmps.delete(k);
      if (reps.some(x => rpKey(x) === S.rpCmpSuc)) S.rpCmpSuc = ""; if (reps.some(x => rpKey(x) === S.rp.suc)) S.rp.suc = "";
      pintarRep(); toast(`Se eliminó todo lo de ${nom}. Ya puede subir su reporte de nuevo.`);
    } catch (x) { avisar(x); }
    return; }
  const a = e.target.closest("[data-rparch]"), sp = e.target.closest("[data-rpsep]"); if (!a && !sp) return; e.preventDefault(); e.stopPropagation();
  if (a) { const v = a.dataset.v === "1", r = [...S.rp.sucs, ...(S.rp.arch || [])].find(x => x.id === a.dataset.rparch); if (!r) return;
    if (v && !confirm(`¿Archivar el reporte de ${rpNomSuc(r)} (${r.desde?.toLocaleDateString("es-PE") || "?"} al ${r.hasta?.toLocaleDateString("es-PE") || "?"})? Sale de la lista y de lo que se va a entregar, pero queda guardado con sus decisiones y su Excel.`)) return;
    const todos = [...S.rp.sucs, ...(S.rp.arch || [])]; r.archivado = v; S.rp.sucs = todos.filter(x => !x.archivado); S.rp.arch = todos.filter(x => x.archivado);
    if (S.rpCmpSuc === rpKey(r)) S.rpCmpSuc = ""; pintarRep();
    if (!S.prev) try { await setDoc(doc(db, "proy_config", r.id), { archivado: v }, { merge: true }); toast(v ? "Reporte archivado" : "Reporte activo otra vez"); } catch (x) { avisar(x); }
    return; }
  const r = S.rp.sucs.find(x => x.id === sp.dataset.rpsep); if (!r) return; const t0 = Date.parse(r.subido), pre = rpElKey(r, ""), base = rpSk(r);
  const l = [...S.rpEleg].filter(([k, el]) => k.startsWith(pre) && el.fecha && Date.parse(el.fecha) < t0), e2 = S.rpCmps.get(base), exOld = e2?.subido && Date.parse(e2.subido) < t0;
  if (!confirm(`Estas ${l.length} decisiones${exOld ? " y su Excel (" + e2.archivo + ")" : ""} son de ANTES de subir este reporte de ${rpNomSuc(r)}: eran del reporte anterior. ¿Separarlas? Este reporte queda limpio para trabajar de nuevo; lo anterior NO se borra: si vuelve a subir el reporte anterior, se le devuelve.`)) return;
  for (const [k, v] of l) { S.rpEleg.delete(k); S.rpEleg.set("ANT:" + k, v); }
  if (exOld) { S.rpCmps.delete(base); S.rpCmps.set("ANT:" + base, e2); }
  pintarRep();
  if (!S.prev) try { await rpGuardarEleg(); if (exOld && e2.id) await setDoc(doc(db, "proy_config", e2.id), { sk: "ANT:" + base }, { merge: true }); toast("Separado: este reporte quedó limpio"); } catch (x) { avisar(x); }
});
$("rpSucs").addEventListener("change", e => { const f = [...e.target.files]; e.target.value = ""; if (f.length) rpCargar(f); });
$("rpLimpiar").addEventListener("click", async () => {
  if (!S.rp.sucs.length && !S.rpCmps.size) return; if (!confirm("¿Quitar los reportes guardados y su Excel de comparación?")) return;
  try { for (const r of [...S.rp.sucs, ...(S.rp.arch || [])]) await deleteDoc(doc(db, "proy_config", r.id || rpId(r))); for (const e of S.rpCmps.values()) if (e.id) await deleteDoc(doc(db, "proy_config", e.id)); } catch (x) { avisar(x); }
  S.rp = { sucs: [], suc: "", q: "", det: false }; S.rpCmps = new Map(); pintarRep(); });
$("rpSuc").addEventListener("change", e => { S.rp.suc = e.target.value; pintarRep(); });
$("rpQ").addEventListener("input", e => { S.rp.q = e.target.value; pintarRep(); });
$("rpDet").addEventListener("change", e => { S.rp.det = e.target.checked; pintarRep(); });
$("rpRes").addEventListener("click", e => { const b = e.target.closest("[data-rpsuc]"); if (!b) return;
  // al elegir una sucursal: su lista de entrega y su comparación
  S.rp.suc = S.rp.suc === b.dataset.rpsuc ? "" : b.dataset.rpsuc; if (S.rp.suc) { S.rpCmpSuc = S.rp.suc; S.rpCmpVer = ""; } pintarRep(); });
$("rpXls").addEventListener("click", () => {
  const R = S.rp, filas = rpFilas(); if (!filas.length) return toast("No hay nada para descargar.");
  const uno = R.suc || R.sucs.length === 1;
  const fila = p => ({ ...(uno ? {} : { Sucursal: rpNomSuc(p.r) }), "Código": p.it.c, Medicamento: p.it.n, Laboratorio: p.it.lab, Cantidad: p.q,
    ...(R.det ? { [`Vendió (${p.dias} días)`]: Math.round(p.venta * 100) / 100, Stock: Math.round(p.stock * 100) / 100 } : {}) });
  // una hoja por auxiliar (1 a 6 y los que no tienen), cada una con sus productos en orden alfabético
  const G = new Map(); for (const p of filas) { const a = auxDe(p.it.c, p.it.lab) || 0; (G.get(a) || G.set(a, []).get(a)).push(p); }
  const hojas = [...G.keys()].sort((a, b) => (a || 99) - (b || 99)).map(a => [auxTxt(a), G.get(a).sort((x, y) => x.it.n.localeCompare(y.it.n, "es") || rpNomSuc(x.r).localeCompare(rpNomSuc(y.r))).map(fila)]);
  excelHojas(hojas, `entregar_${(uno ? rpNomSuc(filas[0].r) : "sucursales").toLowerCase().replace(/\W+/g, "_")}`);
});

// ---- comparar con el Excel del usuario: lo que está en los dos (igual o con otra cantidad), lo que falta en uno u otro ----
S.rpCmps = new Map(); S.rpCmpVer = ""; S.rpCmpSuc = "";
// cada sucursal se compara con SU Excel (se guarda uno por sucursal: proy_config/rpcmp_…)
const rpSk = r => r?.k || r?.suc || r?.est || r?.archivo || "";
// cada reporte se reconoce por su id guardado (no por el nombre del archivo: dos reportes pueden llamarse igual)
const rpKey = r => r?.id || r?.k || r?.archivo || "";
const rpCmpR = () => S.rp.sucs.find(x => rpKey(x) === S.rpCmpSuc) || S.rp.sucs[0];
const rpCmpDe = r => S.rpCmps.get(rpSk(r)) || null;
// cantidad elegida (reporte o su Excel) para los de «Cantidad distinta»: rp_elegido = { «sucursal|código»: { q, de } }
S.rpEleg = new Map();
// GUARDAR las decisiones: un documento por reporte (proy_config/rpel_…); antes iban todas en uno solo y pasaban el límite de 1 MB
const rpGrupoEl = k => k.slice(0, k.lastIndexOf("|"));
async function rpGuardarEleg() {
  const G = new Map(); for (const [k, v] of S.rpEleg) { const g = rpGrupoEl(k); (G.get(g) || G.set(g, []).get(g)).push([k, v]); }
  S.rpElegG ??= new Map();
  for (const g of new Set([...G.keys(), ...S.rpElegG.keys()])) { const datos = JSON.stringify(G.get(g) || []);
    if (S.rpElegG.get(g) === datos) continue;   // ese reporte no cambió
    await setDoc(doc(db, "proy_config", "rpel_" + norm(g).replace(/[^A-Z0-9]+/g, "_").slice(0, 120)), { tipo: "rpel2", g, datos, actualizado: new Date().toISOString() });
    S.rpElegG.set(g, datos); }
}
const rpElKey = (r, c) => (r.k || r.suc || r.est || r.archivo) + "|" + c;
// reportes de antes (guardados por sucursal): decisiones y Excel de ANTES de subir el reporte actual = eran del reporte anterior
const rpAntDe = r => { if (r.k || !r.subido) return 0; const t0 = Date.parse(r.subido), pre = rpElKey(r, ""); let n = 0;
  for (const [k, el] of S.rpEleg || []) if (k.startsWith(pre) && el.fecha && Date.parse(el.fecha) < t0) n++;
  const e = S.rpCmps.get(rpSk(r)); if (e?.subido && Date.parse(e.subido) < t0) n = n || 1; return n; };
// ELIMINAR EN BLOQUE (lo que se está viendo): los que les dura más de N días, o los que droguería tiene en 0
async function rpEliminarBloque(cond, txt, de = "del") {   // de: "del" (eliminar) o "pen" (pasar a pendientes)
  const r = rpCmpR(); if (!r) return;
  const dias = r.dias || 0, l = rpComparar().filter(x => rpEnVer(x) && rpPasaClas(x) && x.res !== "del" && x.res !== de && !(x.el?.auto && x.el.de === "urg1") && !rpUrgViva(r.suc, x.c) && cond(x, dias));
  if (!l.length) return toast("No hay productos que cumplan eso en lo que está viendo.");
  const pl = l.length === 1 ? "" : "s";
  if (!confirm(de === "pen" ? `¿Pasar ${l.length} producto${pl} a «Pendientes» (${txt})? No se entregan por ahora y quedan para decidir después. Se puede deshacer.`
    : `¿Eliminar ${l.length} producto${pl} (${txt})? Pasan a «Eliminados» y no se entregan. Se puede deshacer.`)) return;
  const por = S.perfil?.nombre || S.perfil?.usuario || "", fecha = new Date().toISOString(), antes = [];
  for (const x of l) { const k = rpElKey(r, x.c); antes.push([k, S.rpEleg.get(k) || null]); S.rpEleg.set(k, { q: 0, de, n: x.n, l: x.l, por, fecha, bloque: txt, cmp: true }); S.rfEd?.delete(k); }
  rfGuardarEd();
  S.rpBlUlt = antes; pintarRep(); toast(`${l.length} productos ${de === "pen" ? "pasados a pendientes" : "eliminados"} (${txt})`);
  if (!S.prev) try { await rpGuardarEleg(); } catch (x) { avisar(x); }
}
$("rpBlDura").addEventListener("click", () => { const n = Math.max(1, Math.round(+$("rpBlDias").value || 0));
  rpEliminarBloque((x, d) => { const ld = rpDiasDura(x, d); return ld != null ? ld > n : (x.stock || 0) > 0 && !(x.venta > 0); }, `le dura más de ${n} días`); });
$("rpBlDrog").addEventListener("click", () => { if (rpDrog("00000") == null) return toast("Todavía se está leyendo el stock de droguería; intente en unos segundos.");
  rpEliminarBloque(x => !((rpDrog(x.c) || 0) > 0), "droguería en 0", "pen"); });
$("rpBlDesh").addEventListener("click", async () => { const a = S.rpBlUlt; if (!a) return;
  for (const [k, v] of a) v ? S.rpEleg.set(k, v) : S.rpEleg.delete(k); S.rpBlUlt = null; pintarRep(); toast("Se deshizo el último bloque");
  if (!S.prev) try { await rpGuardarEleg(); } catch (x) { avisar(x); } });
async function rpElegir(c, q, de, info) {
  const r = rpCmpR(); if (!r) return;
  let e = info || rpCmpDe(r)?.items.get(c);
  if (!e) { const pc = prodCat(c), u = (S.ped?.datos || []).find(d => d.cod === c); if (pc || u) e = { n: pc?.n || u?.nom || "", l: pc?.ln || u?.lab || "" }; }
  const k = rpElKey(r, c); if (S.rfEd?.delete(k)) rfGuardarEd(); if (de) S.rpEleg.set(k, { q, de, ...(e ? { n: e.n, l: e.l } : {}), por: S.perfil?.nombre || S.perfil?.usuario || "", fecha: new Date().toISOString() }); else S.rpEleg.delete(k);
  pintarRep();
  if (!S.prev) try { await rpGuardarEleg(); } catch (x) { avisar(x); }
}
const RP_RES = { urg: ["Urgencias que no están en la lista (con stock en droguería)", "amb", "Urgencia"], man: ["Añadidos a mano", "azul", "Añadido"], ok: ["Igual", "verde", "Igual"], dif: ["Cantidad distinta", "amb", "Cantidad distinta"], rep: ["Solo en el reporte (no está en su Excel)", "rojo", "Falta en su Excel"], exc: ["Solo en su Excel (no sale del reporte)", "rojo", "Solo en su Excel"], del: ["Eliminados (no se entregan)", "gris", "Eliminado"], pen: ["Pendientes (por decidir; no se entregan aún)", "azul", "Pendiente"] };
async function rpLeerMiExcel(a) {
  XLSX ??= await import("https://cdn.jsdelivr.net/npm/xlsx@0.18.5/+esm");
  const wb = XLSX.read(await a.arrayBuffer()), filas = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: "", raw: false });
  const iCab = filas.findIndex(f => f.some(v => /^C[OÓ]DIGO$/i.test(String(v).trim()))); if (iCab < 0) throw new Error("no tiene la columna «Código»");
  const cab = filas[iCab].map(v => norm(String(v)).trim()), col = re => cab.findIndex(h => re.test(h));
  const iC = col(/^CODIGO$/), iN = col(/MEDICAMENTO|PRODUCTO|DESCRIPCION/), iL = col(/^LABORATORIO$/), iQ = col(/SE ATENDERA|CANTIDAD|ENTREGAR|ATENDER|ENVIAR|PEDIR/);
  if (iQ < 0) throw new Error("no tiene la columna «Se atenderá» o «Cantidad»");
  const m = new Map();
  for (const f of filas.slice(iCab + 1)) { let c = String(f[iC] ?? "").trim().replace(/\.0$/, ""); if (!/^\d+$/.test(c)) continue; c = c.padStart(5, "0");
    const q = +String(f[iQ] ?? "").replace(",", ".") || 0, x = m.get(c);
    m.set(c, { c, n: iN >= 0 ? String(f[iN]).trim() : "", l: iL >= 0 ? String(f[iL]).trim() : "", q: (x?.q || 0) + q }); }
  return { archivo: a.name, items: m, suc: sucDeNombre(a.name) };
}
// URGENCIA de una sucursal y producto con su ESTADO, igual que en «Seguimiento de urgencias»: la última urgencia (días del criterio de
// Atención) y lo que le llegó (CARGO ENVIO del kardex) desde ese pedido → atendida (llegó todo), parcial (llegó algo) o falta atender.
// est null: todavía no se leyeron los envíos. null si no hay urgencia
// o (Daniel Abastecimiento): { dias: 60, rot: true → parcial que NO vendió lo que llegó ya no se completa, cob: N → si su stock ya cubre lo que falta
// o le alcanza N días con su venta, ya no se fuerza }
function urgEst(suc, c, o = {}) {
  if (!suc || !c) return null; const desde = Date.now() - (o.dias || S.rpUrgDias || 14) * 864e5; let u = null, n = 0;
  for (const d of S.ped?.datos || []) if (d.suc === suc && d.cod === c && d.f && +d.f >= desde) { n++; if (!u || d.f > u.f) u = d; }
  if (!u) return null; const q = Math.max(1, Math.round(+u.q || 1));
  if (!S.sg.env) return { d: u, q, n, est: null, llego: 0, pend: q };
  const env = (S.sg.env.get(suc + "|" + c) || []).filter(e => e.fecha >= fLoc(u.f)), llego = Math.round(env.reduce((a, e) => a + e.q, 0) * 100) / 100;
  const r = { d: u, q, n, llego, envF: env[0]?.fecha || null, est: llego >= q - 1e-6 ? "ok" : llego > 0 ? "parcial" : "falta", pend: Math.max(0, Math.ceil(q - llego - 1e-9)) };
  let w = null; try { w = $("fichaFrame").contentWindow; } catch {}
  // «no rotó» solo se juzga si lo que llegó lleva al menos 5 días en la sucursal
  if (o.rot && r.est === "parcial" && r.envF && w?.ventaDesde && (Date.now() - new Date(String(r.envF).slice(0, 10) + "T12:00:00")) / 864e5 >= DIAS_ROT) { let vd = null; try { vd = w.ventaDesde(c, suc, r.envF)?.q ?? null; } catch {}
    if (vd != null && vd < r.llego * .5) { r.est = "norota"; r.vd = Math.round(vd * 10) / 10; r.pend = 0; } }
  if (o.cob && (r.est === "falta" || r.est === "parcial") && r.pend > 0) { const st = +(S.karStock?.[c]?.[suc]?.[0] || 0); let v30 = null;
    try { const dd = new Date(); dd.setDate(dd.getDate() - 30); v30 = w?.ventaDesde?.(c, suc, fLoc(dd).slice(0, 10))?.q ?? null; } catch {}
    const rit = v30 > 0 ? v30 / 30 : 0, dias = rit > 0 ? Math.round(st / rit) : null;
    if (st >= 1 && (st >= r.pend || (dias != null && dias >= o.cob))) { r.est = "cubre"; r.st = Math.round(st * 10) / 10; r.dias = dias; r.pend = 0; } }
  return r;
}
const URG_DAB = () => ({ dias: Math.max(60, S.rpUrgDias || 14), rot: true, cob: Math.max(1, Math.round(+$("dabDias")?.value || 30)) });
// lo que sale del reporte (vendió − stock) sin elecciones: base de la comparación
function rpBase(r) { const frDe = rpFracc([r]), out = [];
  for (const it of r.items) { const fr = frDe(it.c, it.n), venta = it.ce + (fr ? it.cf / fr : 0), stock = it.se + (fr ? it.sf / fr : 0), q = redPed(venta - stock);
    if (q > 0) out.push({ it, qRep: q, venta, stock }); }
  return out; }
// para cuántos días le alcanza el stock actual: stock ÷ venta diaria (lo vendido ÷ días del reporte)
const rpDiasDura = (x, dias) => x.venta > 0 && dias > 0 ? Math.round((x.stock || 0) / (x.venta / dias)) : null;
// una elección con cantidad 0 cuenta como eliminada (no se entrega): así «Igual» = lo que se entrega
const rpTipoEl = el => el.de === "pen" ? "pen" : el.de === "del" || !(el.q > 0) ? "del" : "ok";
function rpComparar() {
  const R = S.rp, r = rpCmpR(); if (!r) return []; const E = rpCmpDe(r); if (!E) return [];
  const calc = new Map(rpBase(r).map(p => [p.it.c, p])), rep = new Map(r.items.map(it => [it.c, it])), frDe = rpFracc([r]);
  const out = [];
  for (const [c, p] of calc) { const e = E.items.get(c), qe = e ? e.q : null;
    const el = S.rpEleg?.get(rpElKey(r, c)), base = qe == null || qe === 0 ? "rep" : qe === p.qRep ? "ok" : "dif", usa = !!el;
    out.push({ c, n: p.it.n, l: p.it.lab, qr: p.qRep, qe, venta: p.venta, stock: p.stock, base, res: usa ? rpTipoEl(el) : base, el: usa ? el : null }); }
  for (const [c, e] of E.items) { if (calc.has(c) || !(e.q > 0)) continue; const it = rep.get(c), fr = it ? frDe(it.c, it.n) : null, el = S.rpEleg?.get(rpElKey(r, c));
    // si no está en el reporte (no vendió en esos días): vendió 0 y su stock es el del kardex (el mismo que en el módulo de la sucursal)
    const stK = !it && r.suc ? S.karStock?.[c]?.[r.suc]?.[0] : null;
    out.push({ c, n: e.n || it?.n || "", l: e.l || it?.lab || "", qr: 0, qe: e.q, venta: it ? it.ce + (fr ? it.cf / fr : 0) : 0, stock: it ? it.se + (fr ? it.sf / fr : 0) : stK != null ? +stK : 0,
      base: "exc", res: el ? rpTipoEl(el) : "exc", el: el || null,
      por: !it ? "no vendió en los días del reporte" : "su stock alcanza para lo que vendió" }); }
  // URGENCIAS de esta sucursal (los días del criterio de Atención) que no están ni en el reporte ni en su Excel y que droguería tiene en stock: para poder añadirlas
  const ya = new Set(out.map(x => x.c)), sucU = r.suc;
  if (sucU) { const desde = Date.now() - (S.rpUrgDias || 14) * 864e5, U = new Map();
    for (const d of S.ped?.datos || []) { if (d.suc !== sucU || !d.cod || !d.f || +d.f < desde || ya.has(d.cod)) continue;
      const u = U.get(d.cod); if (!u) U.set(d.cod, { d, n: 1 }); else { u.n++; if (d.f > u.d.f) u.d = d; } }
    for (const [c, { d, n }] of U) { const el = S.rpEleg?.get(rpElKey(r, c)), sd = rpDrog(c) || 0, ue = urgEst(sucU, c);
      if (!el && (!(sd > 0) || ue?.est === "ok")) continue;   // ya atendida (le llegó todo) o droguería en 0: no se lista
      const stK = S.karStock?.[c]?.[sucU]?.[0];
      out.push({ c, n: d.nom || el?.n || "", l: d.lab || el?.l || "", qr: 0, qe: null, qu: ue?.pend || Math.max(1, Math.round(d.q || 1)), venta: 0, stock: stK != null ? +stK : 0,
        base: "urg", res: el ? rpTipoEl(el) : "urg", el: el || null, por: `urgencia del ${d.f.toLocaleDateString("es-PE")}${d.q ? " · pidió " + nf(d.q) : ""}${n > 1 ? ` (${n} pedidos)` : ""}` });
      ya.add(c); } }
  // AÑADIDOS A MANO (productos que no salen del reporte, ni de su Excel, ni de urgencias)
  { const pre = rpElKey(r, "");
    for (const [k, el] of S.rpEleg || []) { if (!k.startsWith(pre)) continue; const c = k.slice(pre.length); if (ya.has(c) || rep.has(c)) continue;
      const stK = r.suc ? S.karStock?.[c]?.[r.suc]?.[0] : null;
      out.push({ c, n: el.n || prodCat(c)?.n || "", l: el.l || prodCat(c)?.ln || "", qr: 0, qe: null, venta: 0, stock: stK != null ? +stK : 0, base: "man", res: rpTipoEl(el) === "ok" ? "man" : rpTipoEl(el), el, por: "añadido a mano" }); ya.add(c); } }
  // URGENCIAS SIN ATENDER (falta o parcial, según «Seguimiento de urgencias») con stock en droguería: van SÍ O SÍ en la lista, por lo que
  // falta (lo pedido − lo que le llegó después del pedido). Manda lo que usted eligió a mano en esa fila; lo hecho «en bloque» no cuenta
  // Lo que se decidió en el «Reporte final» (pasado a la lista, cantidad escrita ahí, o su propuesta) es la decisión FINAL: la urgencia no la cambia
  const rfDe = new Map((S.rf?.res || []).filter(y => y.r === r).map(y => [y.c, y]));
  const decFinal = x => x.el?.bloque === "reporte final" || S.rfEd?.has(rpElKey(r, x.c)) || rfDe.has(x.c);
  if (sucU) for (const x of out) { if (x.el && !x.el.bloque) continue; if (decFinal(x)) continue; const ue = urgEst(sucU, x.c);
    if (!ue || !(ue.est === "falta" || ue.est === "parcial") || !(ue.pend > 0) || rfBloq(sucU, x.c) || !((rpDrog(x.c) || 0) > 0)) continue;
    const ya = x.res === "dif" ? Math.max(x.qr || 0, x.qe || 0) : (rpAt(x) || 0); if (ya >= ue.pend) continue;
    x.el = { q: ue.pend, de: "urg1", auto: true }; x.res = "ok"; }
  // UNA SOLA LISTA: si esta sucursal está en el «Reporte final», cada fila queda con lo mismo que se va a entregar
  if (rfDe.size) {
    const at = new Map(out.map(x => [x.c, x]));
    for (const [c, y] of rfDe) { let x = at.get(c); const q = rfQf(y);
      if (!x) { if (!(q > 0)) continue; const e = E.items.get(c);
        x = { c, n: y.n, l: y.l, qr: y.qr || 0, qe: e ? e.q : null, venta: y.venta || 0, stock: y.stock || 0, base: "fin", res: "ok", el: null, por: "" }; out.push(x); at.set(c, x); }
      const el = S.rpEleg?.get(rpElKey(r, c)), man = rpElMan(el) && !S.rfEd.has(rpElKey(r, c));
      if (q > 0) { x.el = man ? el : { q, de: S.rfEd.has(rpElKey(r, c)) ? "rfed" : "fin", auto: true }; x.res = man && x.base === "man" ? "man" : "ok"; }
      else { x.el = man ? el : { q: 0, de: "del", auto: true }; x.res = man && el.de === "pen" ? "pen" : "del"; } }
    for (const x of out) if (!rfDe.has(x.c)) { x.el = { q: 0, de: "del", auto: true }; x.res = "del"; }
  }
  // PENDIENTES: el stock es el de HOY (último kardex), no el del reporte; las demás partes quedan como se cargó el reporte
  for (const x of out) if (x.res === "pen" && r.suc) { const v = S.karStock?.[x.c]?.[r.suc]?.[0];
    if (v != null || S.karStock) { x.stockRep = x.stock; x.stock = +(v || 0); x.stkHoy = true; } }
  return out.sort((a, b) => a.l.localeCompare(b.l) || a.n.localeCompare(b.n));
}
// NOTAS de cada producto (en vivo, las mismas que en el Kardex y el módulo de cada sucursal): comunicado de droguería,
// comentario de la sucursal, atención bloqueada, bloqueo en la sucursal o general, reemplazo
const RESP_TXT_RP = { si_requiere: "Sí se requiere", no_requiere: "No se requiere en esta sucursal", no_se_mueve: "No se mueve", otro_medicamento: "Existe otro producto en su cambio", otros: "Otro" };
function escucharRpNotas() {
  if (S.rpNotSub) return; S.rpNotSub = true; S.rpN = { gest: new Map(), resp: new Map(), bat: new Map(), reemp: new Map() };
  const vivo = (col, k) => S.subs.push(onSnapshot(collection(db, col), sn => { S.rpN[k] = new Map(sn.docs.map(d => [d.id, d.data()])); if (S.vista === "vRep") pintarRpCmp(); else if (S.vista === "vPlan") pintarPlan(); }, () => {}));
  vivo("gestion", "gest"); vivo("atencion_nota", "nota"); vivo("atencion_resp", "resp"); vivo("bloq_aten", "bat"); vivo("reemplazos", "reemp");
  // observaciones de RECEPCIÓN DE PEDIDOS (lo que marca la sucursal al recibir: no llegó, llegó menos, vencido…) de los últimos 120 días
  S.subs.push(onSnapshot(query(collection(db, "entrega_resp"), where("dia", ">=", new Date(Date.now() - 120 * 864e5).toISOString().slice(0, 10))), sn => {
    const m = new Map(); for (const d of sn.docs) { const x = d.data(); if (x.anulado || (x.estado === "ok" && !x.nota)) continue;
      const c = x.cod || d.id.split("__").pop(), k = (x.suc || "") + "|" + c; (m.get(k) || m.set(k, []).get(k)).push(x); }
    S.rpN.rec = m; if (S.vista === "vRep") pintarRpCmp(); }, () => {}));
  // pedidos de urgencia (los mismos que usa el módulo de cada sucursal) y los días que se consideran (criterio de Atención)
  S.subs.push(onSnapshot(doc(db, "proy_config", "atencion_cfg"), d => { S.rpUrgDias = +d.data()?.def?.urgDias || 14; S.rpCfgProd = d.data()?.prod || {}; if (S.vista === "vRep") pintarRpCmp(); }, () => {}));
  cargarPedidos().then(() => { if (S.vista === "vRep") pintarRpCmp(); }).catch(() => {});
  window.cargarClasificacion?.().then(c => { S.rpClas = c; if (S.vista === "vRep") pintarRpCmp(); }).catch(() => {});
  S.subs.push(() => { S.rpNotSub = false; });
}
const quienFecha = d => { const f = d?.fecha?.toDate ? d.fecha.toDate() : d?.fecha ? new Date(d.fecha) : null;
  return [d?.porNombre || "", f && !isNaN(f) ? f.toLocaleString("es-PE", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : ""].filter(Boolean).join(" · "); };
function rpNotas(suc, c, uo) {
  const N = S.rpN || {}, l = [];
  const g = N.gest?.get(c); if (g) l.push({ t: "📢 " + (g.nota || "Comunicado de droguería"), q: quienFecha(g), k: "gest" });
  const r = suc && N.resp?.get(suc + "__" + c);
  if (r) { const alt = r.alternativa || (r.altCod ? String(r.altCod) : ""); l.push({ t: "💬 " + (RESP_TXT_RP[r.estado] || r.estado) + (alt ? ": " + alt : "") + (r.comentario ? (alt ? " · " : ": ") + r.comentario : ""), q: quienFecha(r), k: "resp", es: r.estado, fe: (r.fecha?.toDate ? r.fecha.toDate() : r.fecha ? new Date(r.fecha) : null)?.toISOString?.() || "" }); }
  // producto NUEVO que «se reparte como» otro (lo elige Abastecimiento en el Kardex)
  let nr = null; try { nr = $("fichaFrame").contentWindow?.NUEVO_REF?.get(c); } catch {}
  if (nr?.ref && nr.ref !== c) l.push({ t: `📐 Producto nuevo: se reparte como ${nr.ref} – ${nr.nRef || prodCat(nr.ref)?.n || ""}`, q: quienFecha(nr), k: "ref" });
  const b = N.bat?.get(c); if (b) l.push({ t: "🚫 Atención bloqueada" + (b.motivo ? ": " + b.motivo : ""), q: quienFecha(b), k: "bat" });
  for (const id of [suc + "__" + c, "TODAS__" + c, "DROGUERIA FS__" + c]) { const x = S.bloqueos?.get(id); if (x?.estado === "bloqueado") l.push({ t: "⛔ Bloqueado" + (id.startsWith("TODAS") ? " en todas" : id.startsWith("DROG") ? " en droguería" : " en la sucursal") + (x.motivo ? ": " + x.motivo : ""), q: "", k: "bloq" }); }
  // cantidad fija que puso Abastecimiento en el Kardex (✋) para esa sucursal
  const cf = suc && S.rpCfgProd?.[suc]?.[c];
  if (cf?.q != null) l.push({ t: `✋ Cantidad fija (Kardex): ${nf(cf.q)}`, q: cf.fecha ? "desde " + String(cf.fecha).slice(0, 10).split("-").reverse().join("/") : "", k: "fija" });
  // urgencia de esa sucursal en los últimos días, con su estado de «Seguimiento de urgencias»: 🟢 atendida · 🟡 parcial · 🔴 falta atender
  const ue = urgEst(suc, c, uo);
  if (ue) l.push({ t: `⚡ Urgencia del ${ue.d.f.toLocaleDateString("es-PE")} · pidió ${nf(ue.q)}${ue.n > 1 ? ` (${ue.n} pedidos)` : ""}` +
      (ue.est === "ok" ? ` · 🟢 atendida (llegó ${nf(ue.llego)})` : ue.est === "parcial" ? ` · 🟡 parcial: llegó ${nf(ue.llego)}, falta ${nf(ue.pend)}` : ue.est === "falta" ? " · 🔴 falta atender"
      : ue.est === "norota" ? ` · 🟡 parcial: llegó ${nf(ue.llego)} y no lo vendió (vendió ${nf(ue.vd)}): no se completa` : ue.est === "cubre" ? ` · ✅ ya tiene stock (${nf(ue.st)}${ue.dias != null ? `, le alcanza ${ue.dias} d` : ""}): no se fuerza` : ""),
    q: ue.d.quien || "", k: "urg" + (ue.est === "ok" || ue.est === "norota" || ue.est === "cubre" ? " urg-ok" : ue.est === "parcial" ? " urg-par" : "") });
  // ASIGNADO PARA REPARTO (Seguimiento de urgencias) en los últimos 60 días, con su estado según el kardex (si ya se leyó)
  for (const a of (S.asig || []).filter(a => a.suc === suc && a.cod === c && a.fecha >= fLoc(new Date(Date.now() - 60 * 864e5)).slice(0, 10))) {
    const env = (S.sg.env?.get(suc + "|" + c) || []).filter(e => e.fecha >= a.fecha), llego = Math.round(env.reduce((s2, e) => s2 + e.q, 0) * 100) / 100;
    const est = !S.sg.env ? "" : llego >= (+a.q || 1) ? " · 🟢 completo" : llego > 0 ? ` · 🟡 parcial (llegó ${nf(llego)})` : " · 🔴 pendiente";
    l.push({ t: `🚚 Asignado para reparto el ${fCorta(a.fecha)}: ${nf(+a.q || 0)}${est}${a.nota ? " · " + a.nota : ""}`, q: a.porNombre || "", k: "asig" }); }
  // lo que observó la sucursal al recibir el pedido (Recepción de pedidos)
  for (const x of (suc && N.rec?.get(suc + "|" + c)) || []) {
    const est = x.x === "extra" ? "Llegó sin estar en la lista" : x.x ? "Observación general" : (entEst(x.estado)?.[1] || x.estado || "");
    l.push({ t: "📦 Recepción: " + est + (x.q != null && x.q !== "" ? ` · llegó ${nf(+x.q)}` : "") + (x.nota ? ": " + x.nota : ""), q: [x.porNombre, x.dia ? x.dia.split("-").reverse().join("/") : ""].filter(Boolean).join(" · "), k: "rec" }); }
  // NOTAS que se agregan con «➕ Nota» en el módulo de la sucursal (atencion_nota)
  for (const x of (suc && N.nota?.get(suc + "__" + c)?.notas) || []) l.push({ t: "📝 " + (x.txt || ""), q: [x.por, x.fh ? new Date(x.fh).toLocaleDateString("es-PE") : ""].filter(Boolean).join(" · "), k: "nota", fe: x.fh ? new Date(x.fh).toISOString() : "" });
  const rv = N.reemp?.get(c); if (rv) l.push({ t: "🔁 Reemplazado por " + rv.nuevo + (rv.nNuevo ? " – " + rv.nNuevo : ""), q: "", k: "kr" });
  for (const [v, x] of N.reemp || []) if (x.nuevo === c) l.push({ t: "🔁 Reemplaza a " + v + (x.nViejo ? " – " + x.nViejo : ""), q: "", k: "kr" });
  return l;
}
// línea y familia de cada producto (la misma clasificación del Kardex), para filtrar la comparación
S.rpLin = ""; S.rpFam = "";
const nomNrp = t => String(t || "").trim().toUpperCase().replace(/\s+/g, " ");
function rpClasDe(n) { const C = S.rpClas; if (!C?.p) return { t: "", f: "" }; const a = C.p[nomNrp(n)] || [-1, -1, -1]; return { t: C.t[a[0]] || "", f: C.f[a[2]] || "" }; }
const rpPasaClas = x => { if (S.rpConNotas && !rpNotas(rpCmpR()?.suc || "", x.c).length) return false;   // «solo con notas y comentarios»
  if (!S.rpLin && !S.rpFam) return true; const k = rpClasDe(x.n); return (!S.rpLin || k.t === S.rpLin) && (!S.rpFam || k.f === S.rpFam); };
// lo que se va a entregar de cada fila: la elegida; si son iguales o solo sale del reporte, la del reporte; solo en su Excel: 0
// lo que entra en cada parte: en «Igual» también van los añadidos a mano (los que sí se entregan)
const rpEnVer = (x, ver = S.rpCmpVer) => !ver || x.res === ver || (ver === "ok" && x.res === "man");
// TECLADO pequeño para poner otra cantidad: 0 al 9 y ↵ (guarda). Clic en el número escrito lo borra.
S.rpKp = new Map();
const rpTeclado = c => `<span class="rp-kp" data-kpc="${esc(c)}"><span class="rp-kpv" title="Clic para borrar">${esc(S.rpKp.get(c) || "")}</span>${[1, 2, 3, 4, 5, 6, 7, 8, 9, 0].map(d => `<button type="button" data-kp="${d}">${d}</button>`).join("")}<button type="button" class="rp-kpok" data-kpok title="Guardar esta cantidad">↵</button></span>`;
document.addEventListener("click", e => { const kp = e.target.closest(".rp-kp"); if (!kp) return; const c = kp.dataset.kpc, v = kp.querySelector(".rp-kpv");
  if (e.target.closest(".rp-kpv")) { S.rpKp.delete(c); v.textContent = ""; return; }
  const d = e.target.closest("[data-kp]"); if (d) { const t = ((S.rpKp.get(c) || "") + d.dataset.kp).replace(/^0+(?=\d)/, "").slice(0, 5); S.rpKp.set(c, t); v.textContent = t; return; }
  if (e.target.closest("[data-kpok]")) { const t = S.rpKp.get(c); if (t == null || t === "") return toast("Toque los números de la cantidad y luego ↵"); S.rpKp.delete(c); const q = +t; rpElegir(c, q, q ? "man" : "del"); } });
// STOCK DE DROGUERÍA: siempre del último kardex (proy_config/maestro, el mismo de la ficha y de todos los módulos);
// si todavía no se leyó, el de las listas publicadas
const rpDrog = c => S.karStock ? +(S.karStock[c]?.["DROGUERIA FS"]?.[0] || 0) : S.drogStk ? +(S.drogStk[c]?.[0] || 0) : null;
// stock de HOY de la sucursal (último kardex), debajo del stock del reporte cuando es distinto: si ya le llegó mercadería después del reporte
const rpHoyTxt = (x, suc) => { const v = suc ? S.karStock?.[x.c]?.[suc]?.[0] : null; if (v == null || Math.abs(+v - (x.stock || 0)) < 0.01) return "";
  return `<small class="rp-hoy rp-hoy2" title="El reporte decía ${nf(Math.round((x.stock || 0) * 100) / 100)}; el último kardex dice ${nf(Math.round(+v * 100) / 100)}">hoy ${nf(Math.round(+v * 100) / 100)}</small>`; };
const rpAt = x => x.el ? x.el.q : x.res === "dif" || x.res === "urg" ? null : x.res === "exc" ? 0 : x.qr;
const rpDeTxt = de => ({ urg1: "urgencia sin atender: se atiende lo que falta", urg0: "urgencia de producto sin ventas: se atiende lo pedido", rep: "del reporte", exc: "de su Excel", man: "escrita a mano", add: "añadido", del: "eliminado", pen: "pendiente", fin: "del reporte final", rfed: "escrita en el reporte final" })[de] || "";
function pintarRpCmp() {
  rfLuego();   // el reporte final se vuelve a pintar (con los mismos datos)
  if (escribiendo("rpCmpTabla", pintarRpCmp)) return;
  const R = S.rp, box = $("rpCmpBox"); box.hidden = !R.sucs.length; if (!R.sucs.length) return;
  if (!S.rpCmpSuc || !R.sucs.some(x => rpKey(x) === S.rpCmpSuc)) S.rpCmpSuc = rpKey(R.sucs[0]);
  $("rpCmpSuc").innerHTML = R.sucs.map(r => `<option value="${esc(rpKey(r))}">${esc(rpNomSuc(r))}</option>`).join(""); $("rpCmpSuc").value = S.rpCmpSuc;
  const E = rpCmpDe(rpCmpR());
  if (!E) $("rpBloque").hidden = true;
  if (!E) { $("rpCmpTxt").innerHTML = `Todavía no subió su Excel de <b>${esc(rpNomSuc(rpCmpR()))}</b>. Súbalo para compararlo (cada sucursal se compara con su propio Excel y queda guardado).`; $("rpCmpRes").innerHTML = ""; $("rpCmpTabla").innerHTML = ""; return; }
  // stock de droguería (solo para ver; del último kardex del sistema)
  if (!S.drogStk) cargarDrogStk().then(() => { if (S.vista === "vRep") pintarRpCmp(); });
  const sdV = c => rpDrog(c), sdTxt = c => { const v = sdV(c); return v == null ? "…" : v > 0 ? `<b>${nf(Math.round(v * 100) / 100)}</b>` : '<span class="rojo-t">0</span>'; };
  escucharRpNotas(); rpPrepararVentas(); escucharAsig(); if (!S.sg.env && !S.sg.cargando) sgCargarEnvios(); const sucCmp = (rpCmpR() || {}).suc || "";
  const todos = rpComparar();
  // filtros de línea y familia (opciones: las de los productos de esta comparación)
  const opc = (k, sel, act) => { const v = [...new Set(todos.map(x => rpClasDe(x.n)[k]).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    $(sel).innerHTML = `<option value="">Todas</option>` + v.map(o => `<option ${o === act ? "selected" : ""}>${esc(o)}</option>`).join(""); };
  opc("t", "rpLin", S.rpLin); opc("f", "rpFam", S.rpFam); opc("f", "rpFamB", S.rpFam);
  const l = todos.filter(rpPasaClas), cuenta = k => l.filter(x => rpEnVer(x, k)).length, n2 = v => v == null ? "–" : nf(Math.round(v * 100) / 100);
  const dias = rpCmpR()?.dias || 0, leDura = x => { const d = rpDiasDura(x, dias); return d == null ? (x.stock > 0 ? '<span class="muted">sin venta</span>' : '<span class="muted">·</span>') : `<span class="${d < 7 ? "rojo-t" : ""}">${nf(d)} d</span>`; };
  $("rpCmpTxt").innerHTML = `Su Excel <b>${esc(E.archivo)}</b> (${nf(E.items.size)} productos) contra lo que sale del reporte de <b>${esc(rpNomSuc(rpCmpR()))}</b>.`;
  $("rpCmpRes").innerHTML = ["ok", "dif", "rep", "exc", "urg", "man", "pen", "del"].map(k => `<button type="button" class="card ent-card${S.rpCmpVer === k ? " act" : ""}" data-rpcmpver="${k}"><b>${nf(cuenta(k))}</b><small><span class="chip ${RP_RES[k][1]}">${RP_RES[k][0]}</span></small></button>`).join("");
  $("rpCmpVer").value = S.rpCmpVer;
  $("rpBloque").hidden = false; $("rpBlDesh").hidden = !S.rpBlUlt;
  const v = l.filter(x => rpEnVer(x));
  $("rpCmpTabla").innerHTML = `<thead><tr><th>Código</th><th>Medicamento</th><th class="der" title="Lo que se va a entregar: si son iguales, esa cantidad; si eligió, la elegida">Atender</th><th class="der">Stock sucursal</th><th class="der" title="Stock de droguería del último kardex subido">Stock droguería</th><th>Notas y comentarios</th><th>Laboratorio</th><th class="der">Reporte</th><th class="der">Su Excel</th><th class="der">Diferencia</th><th class="der">Vendió</th><th class="der" title="Para cuántos días le alcanza el stock que tiene: stock ÷ (lo que vendió ÷ días del reporte)">Le dura</th><th title="Lo que vendió esta sucursal: los 3 meses anteriores y el mes en curso por semanas (S1 = días 1-7, S2 = 8-14, S3 = 15-21, S4 = 22 al fin). Del kardex, como en la ficha del producto">Ventas</th><th>Resultado</th></tr></thead><tbody>` +
    (v.length ? v.map(x => `<tr><td><code>${esc(x.c)}</code></td><td><a href="#" class="rp-fp" data-fichap="${esc(x.c)}" data-fichaf="${esc(sucCmp)}" title="Ver la ficha: real vs. pronóstico y reparto por farmacia"><b>${esc(x.n)}</b></a><small class="rp-codm">${esc(x.c)}</small>${auxDe(x.c, x.l) ? `<span class="chip azul rp-auxm">Aux. ${auxDe(x.c, x.l)}</span>` : ""}</td><td class="der rp-at">${rpAt(x) == null ? '<span class="muted">elegir →</span>' : `<b>${nf(rpAt(x))}</b>`}</td><td class="der rp-stk">${n2(x.stock)}${x.stkHoy ? `<small class="rp-hoy" title="Stock de hoy (último kardex). En el reporte decía ${n2(x.stockRep)}">hoy${Math.abs((x.stockRep || 0) - x.stock) > 1e-6 ? ` · rep. ${n2(x.stockRep)}` : ""}</small>` : rpHoyTxt(x, sucCmp)}</td><td class="der">${sdTxt(x.c)}</td><td class="rp-notas">${rpNotas(sucCmp, x.c).map(n => `<div class="rp-nota ${n.k}">${esc(n.t)}${n.q ? ` <small>${esc(n.q)}</small>` : ""}</div>`).join("")}</td><td>${esc(x.l)}${auxDe(x.c, x.l) ? `<br><span class="chip azul">Aux. ${auxDe(x.c, x.l)}</span>` : ""}</td><td class="der"><b>${nf(x.qr)}</b></td><td class="der"><b>${x.qe == null ? "–" : nf(x.qe)}</b></td>
      <td class="der ${(x.qe || 0) - x.qr ? "rojo-t" : ""}">${(x.qe || 0) - x.qr > 0 ? "+" : ""}${nf((x.qe || 0) - x.qr)}</td><td class="der">${n2(x.venta)}</td><td class="der">${leDura(x)}</td><td class="rp-vtas">${rpVentasTxt(x.c, sucCmp)}</td>
      <td>${x.res === "dif" || x.res === "rep" || x.res === "exc" || x.res === "urg" ? `${x.res === "dif" ? "" : `<span class="chip ${RP_RES[x.res][1]}">${RP_RES[x.res][2]}</span>${x.por ? `<br><small class="muted">${esc(x.por)}</small>` : ""}`}<div class="rp-eleg">${x.res === "dif"
          ? `<button type="button" class="btn sm" data-rpel="${esc(x.c)}" data-q="${x.qr}" data-de="rep">Reporte: ${nf(x.qr)}</button><button type="button" class="btn sm" data-rpel="${esc(x.c)}" data-q="${x.qe}" data-de="exc">Excel: ${nf(x.qe)}</button><button type="button" class="rp-b del-b" data-rpel="${esc(x.c)}" data-q="0" data-de="del" title="Eliminar (no se entrega)">✕</button>`
          : `<button type="button" class="rp-b ok-b" data-rpel="${esc(x.c)}" data-q="${x.res === "rep" ? x.qr : x.res === "urg" ? x.qu : x.qe}" data-de="add" title="Añadir ${nf(x.res === "rep" ? x.qr : x.res === "urg" ? x.qu : x.qe)}">✔</button><button type="button" class="rp-b del-b" data-rpel="${esc(x.c)}" data-q="0" data-de="del" title="Eliminar (no se entrega)">✕</button>`}<button type="button" class="rp-b pen-b" data-rpel="${esc(x.c)}" data-q="0" data-de="pen" title="Pendiente (decidir después)">/</button>${rpTeclado(x.c)}</div>`
        : `<span class="chip ${RP_RES[x.res][1]}">${RP_RES[x.res][2]}</span>${x.res === "ok" || x.res === "man" ? ` <button type="button" class="rp-b del-b rp-mini" data-rpel="${esc(x.c)}" data-q="0" data-de="del" title="Cancelar: no se entrega (pasa a Eliminados)">✕</button> ${rpTeclado(x.c)}` : ""}${x.el ? `<br><small class="muted">${x.el.de === "del" ? "eliminado" : x.el.de === "pen" ? "pendiente" : `elegido: <b>${nf(x.el.q)}</b> (${rpDeTxt(x.el.de)})`}${x.el.auto ? "" : ` <button type="button" class="ab-x rp-desh" data-rpel="${esc(x.c)}" title="Deshacer (vuelve a como estaba)">↺</button>`}</small>` : ""}${x.por && !x.el ? `<br><small class="muted">${esc(x.por)}</small>` : ""}`}</td></tr>`).join("")
      : `<tr class="vacia"><td colspan="14">Nada en esta parte.</td></tr>`) + "</tbody>";
}
$("rpCmp").addEventListener("change", async e => { const a = e.target.files[0]; e.target.value = ""; if (!a) return;
  try { const x = await rpLeerMiExcel(a);
    // ¿de qué sucursal es? la del nombre del archivo si tiene su reporte; si no, la que está elegida en «Sucursal»
    // se compara con el reporte ELEGIDO en «Sucursal» (cada reporte es un trabajo aparte, aunque sea de la misma sucursal)
    const r = rpCmpR(); if (!r) return toast("Suba primero el reporte de la sucursal.");
    if (x.suc && r.suc && x.suc !== r.suc && !confirm(`El Excel «${a.name}» parece de ${corto(x.suc)}, pero está elegido el reporte de ${rpNomSuc(r)}. ¿Compararlo con ${rpNomSuc(r)}?`)) return;
    S.rpCmpSuc = rpKey(r); S.rpCmpVer = ""; const sk = rpSk(r), id = "rpcmp_" + norm(sk).replace(/[^A-Z0-9]+/g, "_");
    S.rpCmps.set(sk, { ...x, id }); pintarRep();
    if (!S.prev) await setDoc(doc(db, "proy_config", id), { tipo: "rpcmp", sk, archivo: x.archivo, suc: r.suc || "", items: JSON.stringify([...x.items.values()].map(y => [y.c, y.n, y.l, y.q])), subido: new Date().toISOString() });
    toast(`Su Excel quedó guardado para comparar con ${rpNomSuc(r)}`);
  } catch (x) { toast(`«${a.name}»: ${x.message || x}`); } });
$("rpLin").addEventListener("change", e => { S.rpLin = e.target.value; pintarRpCmp(); });
// AÑADIR un producto que no está en la lista (nuevo o que la sucursal necesita): se busca por código o nombre y se elige la cantidad
$("rpAddQ").addEventListener("input", async e => { await cargarCatalogo(); const l = buscarCat(e.target.value).slice(0, 8), sd = c => rpDrog(c);
  $("rpAddLista").innerHTML = l.map(p => `<button type="button" data-rpadd="${esc(p.c)}"><code>${esc(p.c)}</code> ${esc(p.n)} <small class="muted">${esc(p.ln || "")} · droguería: ${sd(p.c) == null ? "…" : nf(Math.round(sd(p.c) * 100) / 100)}</small></button>`).join("");
  $("rpAddLista").hidden = !l.length; });
$("rpAddLista").addEventListener("click", e => { const b = e.target.closest("[data-rpadd]"); if (!b) return; const p = prodCat(b.dataset.rpadd); if (!p) return;
  S.rpAddSel = p; $("rpAddQ").value = `${p.c} – ${p.n}`; $("rpAddLista").hidden = true; $("rpAddCant").focus(); });
$("rpAddBtn").addEventListener("click", async () => {
  let p = S.rpAddSel; if (!p || !$("rpAddQ").value.startsWith(p.c)) { await cargarCatalogo(); p = prodCat($("rpAddQ").value.trim()) || null; }
  if (!p) return toast("Busque el producto (por código o nombre) y elíjalo de la lista.");
  const q = Math.max(0, Math.round(+$("rpAddCant").value || 0)); if (!q) return toast("Escriba la cantidad a entregar.");
  await rpElegir(p.c, q, "add", { n: p.n, l: p.ln || "" }); S.rpAddSel = null; $("rpAddQ").value = ""; $("rpAddCant").value = "";
  toast(`Añadido: ${p.n} · ${nf(q)}`); });
// ocultar o mostrar las columnas Código y Laboratorio (se recuerda en este equipo); al ocultarlas, el código y el auxiliar van debajo del nombre
const rpCols = () => { const t = $("rpCmpTabla"); t.classList.toggle("rp-sin-cod", !$("rpVerCod").checked); t.classList.toggle("rp-sin-lab", !$("rpVerLab").checked);
  try { localStorage.setItem("rpCols", JSON.stringify([$("rpVerCod").checked, $("rpVerLab").checked])); } catch {} };
try { const [a, b] = JSON.parse(localStorage.getItem("rpCols") || "[true,true]"); $("rpVerCod").checked = a !== false; $("rpVerLab").checked = b !== false; } catch {}
rpCols(); $("rpVerCod").addEventListener("change", rpCols); $("rpVerLab").addEventListener("change", rpCols);
$("rpConNotas").addEventListener("change", e => { S.rpConNotas = e.target.checked; pintarRpCmp(); });
$("rpFam").addEventListener("change", e => { S.rpFam = e.target.value; pintarRpCmp(); });
$("rpFamB").addEventListener("change", e => { S.rpFam = e.target.value; pintarRpCmp(); });   // la misma familia, junto a las acciones en bloque
$("rpCmpSuc").addEventListener("change", e => { S.rpCmpSuc = e.target.value; S.rp.suc = e.target.value; S.rpCmpVer = ""; pintarRep(); });
// cantidad escrita a mano (si no está de acuerdo con ninguna de las dos): se guarda al pulsar Enter o al salir del cuadro
$("rpCmpTabla").addEventListener("change", e => { const i = e.target.closest("[data-rpman]"); if (!i || i.value === "") return;
  const q = Math.max(0, Math.round(+i.value || 0)); rpElegir(i.dataset.rpman, q, q ? "man" : "del"); });
$("rpCmpTabla").addEventListener("click", e => { const b = e.target.closest("[data-rpel]"); if (!b) return; rpElegir(b.dataset.rpel, +b.dataset.q || 0, b.dataset.de || ""); });
$("rpCmpVer").addEventListener("change", e => { S.rpCmpVer = e.target.value; pintarRpCmp(); });
$("rpCmpRes").addEventListener("click", e => { const b = e.target.closest("[data-rpcmpver]"); if (!b) return; S.rpCmpVer = S.rpCmpVer === b.dataset.rpcmpver ? "" : b.dataset.rpcmpver; pintarRpCmp(); });
// LABORATORIO ABREVIADO para los Excel: sin «laboratorio(s)», «S.A.», «SAC», «del Perú», «pharmaceutical»…; si sigue largo, la primera palabra
const labAbr = l => { let t = String(l || "").toUpperCase().replace(/\b(DROGUER[IÍ]A|LABORATORIOS?|LAB\.?|S\.?\s?A\.?\s?C\.?|S\.?\s?A\.?|S\.?R\.?L\.?|E\.?I\.?R\.?L\.?|SRL|SAC|DEL PERU|PERU|PERUANA|INTERNACIONAL|INTERNATIONAL|PHARMACEUTICALS?|PHARMA S\.?A\.?)\b/g, " ").replace(/[.,]+$/,"").replace(/\s+/g, " ").trim();
  if (!t) t = String(l || "").trim(); return t.length > 14 ? t.split(/\s+/)[0] : t; };
// EXCEL RESUMIDO: lo mismo que se está viendo (la parte y los filtros), solo código, medicamento, laboratorio, auxiliar y cantidad;
// ordenado por auxiliar (1, 2, 3… y al final los que no tienen), dentro de cada uno por LABORATORIO de la A a la Z (y luego el medicamento)
$("rpCmpXlsR").addEventListener("click", () => {
  const l = rpComparar().filter(x => rpEnVer(x) && rpPasaClas(x)); if (!l.length) return toast("No hay nada para descargar con estos filtros.");
  const filas = l.map(x => ({ x, a: auxDe(x.c, x.l) || 0 })).sort((p, q) => (p.a || 99) - (q.a || 99) || p.x.l.localeCompare(q.x.l, "es") || p.x.n.localeCompare(q.x.n, "es"))
    .map(({ x, a }) => ({ "Código": x.c, Medicamento: x.n, Laboratorio: labAbr(x.l), Auxiliar: auxTxt(a), Cantidad: rpAt(x) ?? "" }));
  excelDe(filas, "Resumen", "resumen_" + rpNomSuc(rpCmpR() || {}).toLowerCase().replace(/\W+/g, "_"));
});
$("rpCmpXls").addEventListener("click", () => {
  const l = rpComparar().filter(x => rpEnVer(x) && rpPasaClas(x)); if (!l.length) return toast("No hay nada para descargar con estos filtros.");
  const r2 = v => v == null ? "" : Math.round(v * 100) / 100;
  excelDe(l.map(x => ({ "Código": x.c, Medicamento: x.n, Laboratorio: x.l, Auxiliar: auxTxt(auxDe(x.c, x.l)), "Reporte (vendió − stock)": x.qr, "Su Excel": x.qe ?? "", Atender: rpAt(x) ?? "", Diferencia: (x.qe || 0) - x.qr, "Vendió": r2(x.venta), Stock: r2(x.stock), "Stock en el reporte": x.stkHoy ? r2(x.stockRep) : r2(x.stock), "Le dura (días)": rpDiasDura(x, rpCmpR()?.dias || 0) ?? (x.stock > 0 ? "sin venta" : ""), "Stock droguería": rpDrog(x.c) == null ? "" : r2(rpDrog(x.c)), "Notas y comentarios": rpNotas((rpCmpR() || {}).suc || "", x.c).map(n => n.t.replace(/^\S+ /, "") + (n.q ? " (" + n.q + ")" : "")).join(" · "), Resultado: RP_RES[x.res][0] + (x.por ? ": " + x.por : "") })),
    "Comparación", "comparacion_" + rpNomSuc(rpCmpR() || {}).toLowerCase().replace(/\W+/g, "_"));
});

// REPORTE SIN SUCURSAL (el nombre del archivo no la dice, p. ej. «oretga 60d.TXT»): se elige y se guarda en el reporte
$("rpSucsTxt").addEventListener("change", async e => { const sl = e.target.closest("[data-rpsucset]"); if (!sl || !sl.value) return;
  const r = [...S.rp.sucs, ...(S.rp.arch || [])].find(x => x.id === sl.dataset.rpsucset); if (!r) return;
  r.suc = sl.value; r.est = nombreFarm(sl.value); pintarRep(); toast(`El reporte «${r.archivo}» quedó como ${corto(sl.value)}`);
  if (!S.prev) try { await setDoc(doc(db, "proy_config", r.id), { suc: r.suc, est: r.est }, { merge: true }); } catch (x) { avisar(x); } });
/* ===================== REPORTE FINAL: propuesta de cuánto atender a cada sucursal =====================
   Por producto y sucursal (la del último reporte subido de cada una):
   · venta por día = (2 × promedio de los 3 meses anteriores + venta del reporte) ÷ 3, y la semana en curso pesa hasta 40 % (si va más rápido, sube)
   · necesita = venta por día × días a cubrir − stock de hoy (último kardex); urgencia que sigue sin stock: al menos lo pedido; bloqueado: 0; cantidad fija: esa
   · droguería: si alcanza para todos (incluida la reserva de las demás sucursales), se atiende todo; si no, primero todas llegan a los
     días de reserva (también las que no están en la lista) y luego se reparte, de una en una caja, a la que le dura menos */
S.rf = { suc: "", ver: "", q: "", res: null, firma: "", kRef: null, dRef: null };
try { S.rf.T = localStorage.getItem("rfT") != null ? +localStorage.getItem("rfT") : 15; S.rf.N = +localStorage.getItem("rfN") || 30; S.rf.R = localStorage.getItem("rfR") != null ? +localStorage.getItem("rfR") : 7; S.rf.tn = JSON.parse(localStorage.getItem("rfTN") || "{}") || {}; S.rfEd = new Map(JSON.parse(localStorage.getItem("rfEd") || "[]")); }
catch { S.rf.T = 15; S.rf.N = 30; S.rf.R = 7; S.rf.tn = {}; S.rfEd = new Map(); }
// «Atender los que se acaban en» y «cubrirlos para»: cada sucursal puede tener los suyos; si no, usa los generales (los de «Todas»).
// «Si droguería no alcanza, guardar…» es uno solo para todas
const rfSucNom = r => r?.suc || rpNomSuc0(r);
const rfTNde = nom => { const o = S.rf.tn?.[nom] || {}; return { T: o.T != null ? o.T : S.rf.T, N: Math.max(1, o.N != null ? o.N : S.rf.N), propio: o.T != null || o.N != null }; };
const rfSelR = () => S.rf.suc ? rfSucs().find(r => rpKey(r) === S.rf.suc) : null;
// GUARDADO AUTOMÁTICO de las cantidades cambiadas en el reporte final: en este navegador (al instante) y en la nube
// (proy_config/rfed_<usuario>, 1,5 s después de dejar de escribir), así no se pierden si la página se recarga o se abre en otra PC
const rfGuardarEd = () => { try { localStorage.setItem("rfEd", JSON.stringify([...S.rfEd].slice(-4000))); localStorage.setItem("rfEdT", String(Date.now())); } catch {}
  rfMarca("guardando…"); clearTimeout(S.rfEdTm); S.rfEdTm = setTimeout(rfSubirEd, 1500); };
const rfMarca = t => { const m = $("rfGuardado"); if (m) m.textContent = t ? "💾 " + t : ""; };
async function rfSubirEd() {
  if (S.prev || !S.perfil?.uid) return rfMarca("guardado en este navegador");
  try { await setDoc(doc(db, "proy_config", "rfed_" + S.perfil.uid), { tipo: "rfed", datos: JSON.stringify([...S.rfEd].slice(-4000)), t: Date.now() });
    rfMarca("guardado " + new Date().toLocaleTimeString("es-PE", { hour: "2-digit", minute: "2-digit" })); }
  catch { rfMarca("guardado solo en este navegador (sin conexión)"); }
}
async function rfBajarEd() {   // al abrir: si en la nube hay cambios más nuevos (p. ej. de otra PC), se usan esos
  if (S.rfEdBaj || !S.perfil?.uid || S.prev) return; S.rfEdBaj = true;
  try { const d = (await getDoc(doc(db, "proy_config", "rfed_" + S.perfil.uid))).data(), tl = +(localStorage.getItem("rfEdT") || 0);
    if (d && +d.t > tl) { S.rfEd = new Map(JSON.parse(d.datos || "[]")); try { localStorage.setItem("rfEd", d.datos || "[]"); localStorage.setItem("rfEdT", String(d.t)); } catch {} rfLuego(); }
    else if (S.rfEd.size && (!d || +d.t < tl)) rfSubirEd(); } catch {}
}
// NO REPINTAR MIENTRAS ESCRIBE: si el cursor está en un campo de esa tabla, se repinta recién al salir del campo
// (antes los avisos en vivo repintaban la tabla y se perdía el número que estaba escribiendo)
function escribiendo(id, fn) {
  const a = document.activeElement, t = $(id);
  if (!a || !t || a.tagName !== "INPUT" || !t.contains(a)) return false;
  if (!a.dataset.esperaRep) { a.dataset.esperaRep = "1"; a.addEventListener("blur", () => setTimeout(fn, 0), { once: true }); }
  return true;
}
const rfVen = (c, f) => { if (!S.rpVtasOk || !f) return null; try { return $("fichaFrame").contentWindow.ventasRes(c, f); } catch { return null; } };
// venta por día de un producto en una sucursal. Venta del mes = la MAYOR de: promedio ponderado de los 3 meses anteriores
// (1-2-3, el más reciente pesa más), el último mes completo, y lo que va del mes en curso + lo que falta al ritmo medio entre este mes y el último.
// · Si el último mes fue ATÍPICO (más del doble de lo normal = la mediana de los 3 meses) y este mes no lo confirma, no se toma ese mes.
// · conserv (la sucursal dijo «no requiere» / «no se mueve»): se toma solo el mes normal (la mediana), sin el ritmo de este mes.
// Sin ventas mensuales: la del reporte.
function rfDem(c, f, ventaRep, diasRep, conserv = false) {
  const v = rfVen(c, f), dRep = diasRep > 0 && ventaRep != null ? ventaRep / diasRep : null;
  let meses = null, dAct = null, dia = 0, mes = null, wavg = null, ult = null, proy = null, med = null, atip = false, rapido = false, vaMes = null;
  if (v && !v.sin) { meses = v.meses; const q = v.meses.map(([, x]) => x || 0); wavg = (q[0] + 2 * q[1] + 3 * q[2]) / 6; ult = q[2]; med = [...q].sort((a, b) => a - b)[1];
    let ultU = ult, va = null, fin = 30;
    if (v.conDias && v.dia > 0) { dia = v.dia; va = v.sem.reduce((a, b) => a + b, 0); dAct = va / v.dia; fin = new Date(+v.act.slice(0, 4), +v.act.slice(5, 7), 0).getDate(); }
    // último mes atípico: más del doble del mes normal y este mes no va a ese ritmo
    // el mes ATÍPICO no lo decide la página: solo cuenta si la sucursal lo dice (respuesta «no se requiere» / «no se mueve»
    // o un comentario que diga atípico / inusual): eso llega como conserv y se toma su mes normal
    mes = conserv ? med : Math.max(wavg, ultU);
    if (va != null && !conserv) { const rit = dia >= 5 ? (dAct + ultU / fin) / 2 : ultU / fin;   // lo que falta: al ritmo medio entre este mes y el último (desde el día 5)
      proy = va + rit * Math.max(0, fin - dia);
      // VENTA INUSUAL al inicio del mes: si a ese ritmo el mes pasaría del doble de su mes normal (p. ej. en la 1.ª semana ya vendió
      // lo de un mes), no se proyecta: se toma su mes normal y se le repone lo vendido este mes, para ver cómo se mueve
      if (proy > 2 * Math.max(mes, 0.5) + 1e-9) { rapido = true; vaMes = va; proy = null; }
      else mes = Math.max(mes, proy); } }
  const d = mes != null ? mes / 30.4 : (conserv ? 0 : dRep ?? 0), base = wavg != null ? wavg / 30.4 : (dRep ?? 0);
  return { d, base, wavg, ult, proy, med, atip, rapido, vaMes, conserv, dRep, dAct, dia, meses, sinHist: !v, sube: !conserv && proy != null && dia >= 5 && proy > wavg * 1.3 && proy >= 1, baja: proy != null && dia >= 10 && proy < wavg * 0.5 && wavg >= 1 };
}
const rfBloq = (suc, c) => { for (const id of [suc + "__" + c, "TODAS__" + c]) { const x = S.bloqueos?.get(id); if (x?.estado === "bloqueado") return "⛔ bloqueado" + (id.startsWith("TODAS") ? " en todas" : "") + (x.motivo ? ": " + x.motivo : ""); }
  const b = S.rpN?.bat?.get(c); return b ? "🚫 atención bloqueada" + (b.motivo ? ": " + b.motivo : "") : ""; };
// las sucursales en trabajo: el último reporte subido de cada una (S.rp.sucs viene ordenado del último al primero)
const rfSucs = () => { const v = new Set(), out = []; for (const r of S.rp.sucs) { const k = r.suc || rpKey(r); if (v.has(k)) continue; v.add(k); out.push(r); } return out; };
function rfCalcular() {
  const RD = Math.max(0, S.rf.R), sucs = rfSucs(), enT = new Set(sucs.map(r => r.suc).filter(Boolean));
  const otras = FARMACIAS.filter(f => /^ALMACEN /.test(f) && !enT.has(f)), desdeU = Date.now() - (S.rpUrgDias || 14) * 864e5;
  const filas = [], porCod = new Map();
  for (const r of sucs) {
    const suc = r.suc, frDe = rpFracc([r]), E = rpCmpDe(r), m = new Map(), { T, N } = rfTNde(rfSucNom(r));
    const fila = c => m.get(c) || m.set(c, { c, n: "", l: "", qr: 0, qe: null, venta: null, stockRep: null, urg: null, man: false }).get(c);
    for (const it of r.items) { const fr = frDe(it.c, it.n), venta = it.ce + (fr ? it.cf / fr : 0), stock = it.se + (fr ? it.sf / fr : 0);
      if (!(venta > 0)) continue; Object.assign(fila(it.c), { n: it.n, l: it.lab, venta, stockRep: stock, qr: redPed(venta - stock) }); }
    for (const [c, e] of E?.items || []) if (e.q > 0) { const x = fila(c); x.qe = e.q; x.n ||= e.n; x.l ||= e.l; }
    // URGENCIAS: la última de cada producto; si después del pedido hubo un envío a esa sucursal (kardex), ya está ATENDIDA y no cuenta
    const U = new Map();
    if (suc) for (const d of S.ped?.datos || []) { if (d.suc !== suc || !d.cod || !d.f || +d.f < desdeU) continue;
      const u = U.get(d.cod); if (!u) U.set(d.cod, { q: Math.max(1, Math.round(+d.q || 1)), f: d.f, n: 1, nom: d.nom, lab: d.lab }); else { u.n++; if (d.f > u.f) Object.assign(u, { f: d.f, q: Math.max(1, Math.round(+d.q || 1)) }); } }
    for (const [c, u] of U) { const ue = urgEst(suc, c);   // estado como en «Seguimiento de urgencias»: llegó todo / parte / nada
      u.at = ue?.est == null ? null : ue.est === "ok"; u.parcial = ue?.est === "parcial"; u.llego = ue?.llego || 0; u.pend = ue?.pend ?? u.q; u.envF = ue?.envF || null;
      if (u.at === true && !m.has(c)) continue;   // atendida y no sale del reporte ni de su Excel: no se lista
      const x = fila(c); x.n ||= u.nom || ""; x.l ||= u.lab || ""; x.urg = u; }
    const pre = rpElKey(r, "");
    for (const [k, el] of S.rpEleg || []) { if (!k.startsWith(pre) || !rpElMan(el) || !(el.q > 0)) continue; const c = k.slice(pre.length);
      if (manAtendido(suc, c, el)) continue; const x = fila(c); x.n ||= el.n || ""; x.l ||= el.l || ""; x.man = true; }
    // ASIGNACIONES DE REPARTO («Seguimiento de urgencias», últimos 60 días) que aún no le llegan: van hasta que el kardex muestre el envío
    if (suc) { const d60 = fLoc(new Date(Date.now() - 60 * 864e5)).slice(0, 10);
      for (const a of S.asig || []) { if (a.suc !== suc || !a.cod || !a.fecha || a.fecha < d60) continue;
        const llego = (S.sg.env?.get(suc + "|" + a.cod) || []).filter(e => e.fecha >= a.fecha).reduce((s2, e) => s2 + e.q, 0), pend = Math.max(0, Math.ceil((+a.q || 1) - llego - 1e-9));
        if (!(pend > 0)) continue; const x = fila(a.cod); x.n ||= a.nom || ""; x.l ||= a.lab || ""; x.asigQ = Math.max(x.asigQ || 0, pend); } }
    for (const x of m.values()) {
      const pc = prodCat(x.c); x.n ||= pc?.n || x.c; x.l ||= pc?.ln || "";
      const kv = suc ? S.karStock?.[x.c]?.[suc]?.[0] : null, stock = S.karStock && suc ? +(kv || 0) : (x.stockRep ?? 0);
      // lo que respondió la sucursal (atencion_resp): «no requiere» / «no se mueve» → solo el mes normal; «existe otro producto» → no se atiende
      const resp = suc ? S.rpN?.resp?.get(suc + "__" + x.c) : null, conserv = resp && (resp.estado === "no_requiere" || resp.estado === "no_se_mueve"
        || /AT[IÍ]PIC|INUSUAL|POCO USUAL|FUERA DE LO (NORMAL|COMUN|COMÚN)/i.test(String(resp.comentario || "")));
      const dem = rfDem(x.c, suc, x.venta, r.dias, !!conserv), d = dem.d, fija = suc ? S.rpCfgProd?.[suc]?.[x.c] : null;
      let bloq = suc ? rfBloq(suc, x.c) : ""; if (!bloq && resp?.estado === "otro_medicamento") bloq = "💬 la sucursal usa otro producto en su cambio" + (resp.alternativa || resp.altCod ? ": " + (resp.alternativa || resp.altCod) : "");
      x.resp = resp ? (RESP_TXT_RP[resp.estado] || resp.estado) + (resp.comentario ? ": " + resp.comentario : "") : "";
      let need = redPed(d * N - stock), min = redPed(d * RD - stock), por = "";
      // solo los que se ACABAN en los días elegidos (o antes): los demás no se atienden ahora (las urgencias justificadas y la cantidad fija sí)
      x.dura = d > 0 ? stock / d : null; x.noAcaba = false;
      if (T > 0 && (x.dura != null ? x.dura > T * 1.1 + 1e-9   /* un poco más o un poco menos: +10 % */ : stock > 0)) { need = 0; min = 0; x.noAcaba = true; }
      // venta inusual este mes: se le repone lo vendido este mes (si su stock no lo cubre ya)
      // PISO: si el reporte (vendió − stock) y su Excel dicen cantidades distintas, se le da al menos el punto medio (reporte 3 y Excel 1 → 2)
      x.piso = 0; x.pisoSube = false;
      if (!x.noAcaba && x.qe > 0 && x.qr > 0) { const p = Math.round((x.qr + x.qe) / 2); x.piso = p; if (p > need) { need = p; x.pisoSube = true; } }
      x.repVa = 0;
      if (dem.rapido && dem.vaMes > 0 && (!x.noAcaba || stock < dem.vaMes)) { const q = Math.round(dem.vaMes); if (q > need) { x.repVa = q; need = q; min = Math.max(min, Math.min(q, redPed(d * RD - stock))); x.noAcaba = false; } }
      // URGENCIA SIN ATENDER (falta o parcial): va SÍ O SÍ, por lo que falta (lo pedido − lo que le llegó después del pedido).
      // Si droguería no alcanza, entra al reparto parejo con al menos 1
      if (x.urg) { x.urg.just = 0;
        if (x.urg.at === false && x.urg.pend > 0) { x.urg.just = x.urg.pend; need = Math.max(need, x.urg.pend); min = Math.max(min, 1); x.noAcaba = false; } }
      if (x.man) { const el = S.rpEleg.get(rpElKey(r, x.c)); need = Math.max(need, el?.q || 0); min = Math.max(min, el?.q || 0); x.noAcaba = false; }
      if (x.asigQ) { need = Math.max(need, x.asigQ); min = Math.max(min, 1); x.noAcaba = false; }
      // EL ESTUDIO DA 0 PERO EL REPORTE O SU EXCEL DICEN QUE SÍ: se pone para atender (pintado de naranja).
      // Solo el reporte → lo del reporte; solo su Excel → lo de su Excel; los dos → el punto medio. Droguería lo limita en el reparto
      x.forz = 0;
      if (!(need > 0) && fija?.q == null && (x.qr > 0 || x.qe > 0)) {
        const f = x.qr > 0 && x.qe > 0 ? Math.max(1, Math.round((x.qr + x.qe) / 2)) : x.qr > 0 ? x.qr : x.qe;
        need = f; min = Math.max(min, 1); x.noAcaba = false; x.forz = f; }
      if (fija?.q != null) { const rec = Math.max(0, Math.floor(stock - (+fija.st0 || 0) + 1e-9)); need = Math.max(0, Math.round(+fija.q || 0) - rec); min = need; por = "✋ cantidad fija"; }
      if (bloq) { need = 0; min = 0; por = bloq; x.forz = 0; }
      min = Math.min(min, need);
      const row = { ...x, r, suc, T, N, stock, dem, d, need, min, bloq, fija: fija?.q != null, por, prop: need, lim: false, reparto: "" };
      filas.push(row); (porCod.get(x.c) || porCod.set(x.c, []).get(x.c)).push(row);
    }
  }
  // REPARTO del stock de droguería
  for (const [c, rows] of porCod) {
    const drog = rpDrog(c);
    for (const x of rows) x.drog = drog;
    if (drog == null) continue;
    const avail0 = Math.max(0, Math.floor(drog + 1e-9));
    if (!rows.some(x => x.need > 0)) continue;
    const res = [];
    // LAS DEMÁS SUCURSALES (las que no están en esta lista), con su stock y su venta del kardex: entran al reparto igual que las de la
    // lista (misma regla: solo si se les acaba en los días elegidos; necesitan lo de los días a cubrir menos su stock). Lo que les toca
    // no se entrega aquí: se queda guardado en droguería para ellas
    if (S.karStock) for (const f of otras) { const st = +(S.karStock[c]?.[f]?.[0] || 0), dm = rfDem(c, f, null, 0), { T, N } = rfTNde(f); if (!(dm.d > 0)) continue;
      if (T > 0 && st / dm.d > T * 1.1 + 1e-9) continue;
      const need = redPed(dm.d * N - st); if (!(need > 0)) continue;
      res.push({ f, st, d: dm.d, need, min: Math.min(need, redPed(dm.d * RD - st)), g: 0, otra: true }); }
    const totRes = res.reduce((a, x) => a + x.need, 0);
    const tot = rows.reduce((a, x) => a + x.need, 0);
    if (!tot) continue;
    for (const x of rows) x.resOtras = res;
    if (tot + totRes <= avail0) continue;
    // DROGUERÍA NO ALCANZA: se reparte PAREJO entre todas según su venta (la urgencia no pasa por delante: con poco stock todas lo necesitan);
    // la reserva de cada una es la de sus días de reserva (salvo la cantidad fija del Kardex)
    const parts = [...rows.map(x => ({ x, st: x.stock, d: x.d, need: x.need, min: x.fija ? x.min : Math.min(x.need, Math.max(redPed(x.d * RD - x.stock), x.piso || 0, x.repVa || 0, x.urg?.just ? 1 : 0)), g: 0 })), ...res];
    const cov = p => (p.st + p.g) / Math.max(p.d, 1e-6), urge = () => 0;
    let av = avail0;
    const dar = (ok, orden) => { while (av > 0) { let b = null; for (const p of parts) if (ok(p) && (!b || orden(p, b) < 0)) b = p; if (!b) break; b.g++; av--; } };
    dar(p => p.g < p.min, (a, b) => urge(a) - urge(b) || cov(a) - cov(b));          // 1) todas a los días de reserva (primero a la que le dura menos)
    // 2) lo que queda, a la que le dura menos (de TODAS las sucursales), pero solo hasta 2 veces los días de reserva (con 7: dos semanas);
    //    lo que sobra después se queda en droguería hasta que llegue el pedido
    const tope = RD > 0 ? 2 * RD : Infinity;
    dar(p => p.g < p.need && (p.st + p.g) < p.d * tope - 1e-9, (a, b) => urge(a) - urge(b) || cov(a) - cov(b));
    const txt = `Droguería tiene ${nf(Math.round(drog * 100) / 100)}: ` + parts.filter(p => !p.otra && (p.g || p.need)).map(p => `${rpNomSuc0(p.x.r)} ${p.g}/${p.need}`).join(", ") +
      (res.length ? ` · se guarda para las demás: ${res.map(p => `${corto(p.f)} ${p.g}/${p.need}`).join(", ")}` : "") + (av > 0 ? ` · queda en droguería: ${nf(av)} (todas ya tienen para ${tope} días)` : "");
    for (const p of parts) if (!p.otra) { p.x.prop = p.g; p.x.lim = avail0 > 0 && p.g < p.need; p.x.reparto = txt; }
  }
  return filas;
}
const rfKey = x => rpElKey(x.r, x.c);
// decisión suya en «Comparar con mi Excel» (no las automáticas ni lo que se pasó desde el reporte final)
const rpElMan = el => !!el && !el.auto;   // TODO lo que usted decidió: en el reporte final (lo pasado a la lista), en la comparación, uno por uno o en bloque
// urgencia sin atender (falta o parcial) con stock en droguería: lo «en bloque» no la quita
const rpUrgViva = (suc, c) => { const ue = urgEst(suc, c); return !!ue && (ue.est === "falta" || ue.est === "parcial") && ue.pend > 0 && (rpDrog(c) || 0) > 0; };
// un producto AÑADIDO A MANO ya está atendido cuando el kardex muestra envíos a esa sucursal (desde que se añadió) por lo añadido
function manAtendido(suc, c, el) {
  if (!suc || !el?.fecha || !(el.q > 0) || !S.sg.env) return false; const f = fLoc(new Date(el.fecha));
  return (S.sg.env.get(suc + "|" + c) || []).filter(e => e.fecha >= f).reduce((a, e) => a + e.q, 0) >= el.q - 1e-6; }
const rfQf = x => { const k = rfKey(x); if (S.rfEd.has(k)) return S.rfEd.get(k); const el = S.rpEleg?.get(k);
  if (rpElMan(el) && !manAtendido(x.suc, x.c, el)) return el.de === "pen" ? 0 : (el.q || 0); return x.prop; };
function rfPorque(x) {
  const n2 = v => nf(Math.round(v * 100) / 100), t = [];
  if (x.bloq) return x.bloq;
  if (x.forz) t.push(`🟧 el estudio daba 0, pero ${x.qr > 0 && x.qe > 0 ? `el reporte dice ${nf(x.qr)} y su Excel ${nf(x.qe)}: se pone el punto medio` : x.qr > 0 ? `el reporte dice ${nf(x.qr)}` : `su Excel dice ${nf(x.qe)}`}: se atiende ${nf(x.forz)}${x.lim ? " (hasta lo que alcanza en droguería)" : ""}`);
  if (x.resp) t.push("💬 sucursal: " + x.resp + (x.dem.conserv ? ` → se toma solo su mes normal (${nf(Math.round((x.dem.med || 0) * 10) / 10)})` : ""));
  if (x.dem.atip) t.push(`último mes atípico (${nf(Math.round(x.dem.ult * 10) / 10)}): se toma su mes normal (${nf(Math.round(x.dem.med * 10) / 10)})`);
  if (x.fija) t.push("✋ cantidad fija (Kardex)");
  else if (x.noAcaba && !x.need) t.push(x.dura != null ? `le dura ${nf(Math.round(x.dura))} d (más de ${x.T}): no se atiende ahora` : "tiene stock y no vende: no se atiende");
  else if (x.d > 0 && !x.noAcaba) t.push(`se toma ${n2(x.d * 30.4)}/mes (${x.dem.conserv ? "mes normal" : x.dem.wavg != null ? `prom. ${n2(x.dem.wavg)} · último mes ${n2(x.dem.atip ? x.dem.med : x.dem.ult)}${x.dem.proy != null ? ` · este mes va a ${n2(x.dem.proy)}` : ""}: el mayor` : "del reporte"}) · tiene ${n2(x.stock)} · para ${x.N} d necesita ${nf(x.need)}`);
  else if (x.urg) t.push("sin venta registrada");
  if (x.asigQ) t.push(`asignado para reparto: falta ${nf(x.asigQ)}`);
  if (x.man) t.push("añadido a mano (va hasta que le llegue)");
  else t.push("sin venta en los últimos meses");
  if (x.pisoSube) t.push(`reporte ${nf(x.qr)} y su Excel ${nf(x.qe)}: se le da al menos ${nf(x.piso)}`);
  if (x.dem.rapido) t.push(`⚡ venta inusual este mes: ya vendió ${n2(x.dem.vaMes)} en ${x.dem.dia} días (más que su mes normal): no se proyecta${x.repVa ? `, se le repone lo vendido: ${nf(x.repVa)}` : ""}`);
  if (x.dem.sube) t.push("↑ este mes va más rápido");
  if (x.dem.baja) t.push("↓ este mes va más lento");
  if (x.urg) { const u = x.urg, fu = `urgencia del ${u.f.toLocaleDateString("es-PE")} · pidió ${nf(u.q)}${u.n > 1 ? ` (${u.n} pedidos)` : ""}`;
    t.push(u.at === true ? `🟢 ${fu}: ya atendida (llegó ${nf(u.llego)}${u.envF ? " el " + fCorta(String(u.envF).slice(0, 10)) : ""})` : u.at == null ? `⚡ ${fu} · verificando si ya se atendió…`
      : u.parcial ? `🟡 ${fu} · parcial: llegó ${nf(u.llego)}, se atiende lo que falta: ${nf(u.pend)}` : `🔴 ${fu} · falta atender: se atiende ${nf(u.pend)}`); }
  if (x.drog != null && !(x.drog >= 1) && x.need > 0) t.push("droguería en 0");
  else if (x.lim) t.push("⚠ " + x.reparto);
  else if (x.resOtras?.length && x.need > 0) t.push(`alcanza también para ${x.resOtras.length} sucursal${x.resOtras.length === 1 ? "" : "es"} más que no están en la lista (${x.resOtras.map(p => corto(p.f) + " " + p.need).join(", ")})`);
  if (x.dem.sinHist) t.push("(aún sin ventas mensuales: solo el reporte)");
  return t.join(" · ");
}
function rfVisibles() {
  const q = norm(S.rf.q || "").trim(), hoy = rfHoyMap();
  return (S.rf.res || []).filter(x => (!S.rf.suc || rpKey(x.r) === S.rf.suc) && (!q || norm(`${x.c} ${x.n} ${x.l}`).includes(q))).map(x => (x.hoy = hoy.get(rpKey(x.r) + "|" + x.c) || 0, x))
    .filter(x => { const v = S.rf.ver, qf = rfQf(x);
      return !v || (v === "si" ? qf > 0 : v === "no" ? !(qf > 0) : v === "lim" ? x.lim : v === "d0" ? x.drog != null && !(x.drog >= 1) : v === "dif" ? qf !== x.hoy : v === "ed" ? S.rfEd.has(rfKey(x)) : v === "urg" ? x.urg && x.urg.at !== true : v === "forz" ? x.forz > 0 : true); })
    .sort((a, b) => (S.rf.suc ? 0 : rpNomSuc(a.r).localeCompare(rpNomSuc(b.r))) || a.l.localeCompare(b.l) || a.n.localeCompare(b.n));
}
// lo que hoy está en «Lo que se va a entregar» (con las decisiones ya tomadas)
const rfHoyMap = () => new Map((S.rp.res || []).map(p => [rpKey(p.r) + "|" + p.it.c, p.q]));
const rfLuego = () => { clearTimeout(S.rfT); S.rfT = setTimeout(pintarRf, 300); };
function pintarRf() {
  const box = $("rfBox"), sucs = rfSucs(); box.hidden = !sucs.length || S.vista !== "vRep"; if (box.hidden) return;
  if (escribiendo("rfTabla", pintarRf)) return; rfBajarEd();
  escucharRpNotas(); escucharAsig(); rpPrepararVentas(); if (!S.drogStk && !S.karStock) cargarDrogStk().then(rfLuego); if (!S.sg.env && !S.sg.cargando) sgCargarEnvios();
  if (!S.auxMap) cargarAux(); if (!S.rp.res) rpCalcular(); if (!S.rf.catPed) { S.rf.catPed = true; cargarCatalogo().then(() => { S.rf.firma = ""; rfLuego(); }).catch(() => {}); }
  if (S.rf.suc && !sucs.some(r => rpKey(r) === S.rf.suc)) S.rf.suc = "";
  $("rfSuc").innerHTML = `<option value="">Todas (${sucs.length})</option>` + sucs.map(r => `<option value="${esc(rpKey(r))}">${esc(rpNomSuc(r))}</option>`).join(""); $("rfSuc").value = S.rf.suc;
  { const sr = rfSelR(), tn = sr ? rfTNde(rfSucNom(sr)) : { T: S.rf.T, N: S.rf.N }; $("rfT").value = tn.T; $("rfN").value = tn.N;
    $("rfTNinfo").innerHTML = sr ? (tn.propio ? `días propios de <b>${esc(rpNomSuc0(sr))}</b> <button type="button" class="btn sm" data-rftnreset="1" title="Quitar sus días propios y usar los generales (${S.rf.T ? S.rf.T + " d" : "todos"} → ${S.rf.N} d)">↺ usar los generales</button>` : `${esc(rpNomSuc0(sr))} usa los generales; si los cambia, quedan solo para ella`) : `generales: valen para las sucursales sin días propios`; }
  $("rfR").value = S.rf.R; $("rfVer").value = S.rf.ver;
  let ff = ""; try { ff = S.rpVtasOk ? $("fichaFrame").contentWindow?.fichaDatosFirma?.() || "" : ""; } catch {}
  const firma = [ff, S.rf.T, S.rf.N, JSON.stringify(S.rf.tn || {}), S.rf.R, sucs.map(rpKey).join(","), [...S.rpCmps.values()].map(e => e.id + e.subido).join(","), S.ped?.datos?.length || 0, S.bloqueos?.size || 0, S.rpN?.bat?.size || 0, S.rpN?.resp?.size || 0, S.rpUrgDias, JSON.stringify(S.rpCfgProd || {}).length, S.rpEleg?.size || 0, S.asig?.length || 0, [...(S.rpEleg || []).values()].reduce((a, e) => a + (+e.q || 0) + (e.fecha || "").length, 0)].join("|");
  if (firma !== S.rf.firma || S.rf.kRef !== S.karStock || S.rf.dRef !== S.drogStk || S.rf.eRef !== S.sg.env || !S.rf.res) { S.rf.res = rfCalcular(); S.rf.firma = firma; S.rf.kRef = S.karStock; S.rf.dRef = S.drogStk; S.rf.eRef = S.sg.env; setTimeout(pintarRep, 0); }
  const todos = S.rf.res, hoy = rfHoyMap(), n2 = v => v == null ? "–" : nf(Math.round(v * 100) / 100);
  $("rfRes").innerHTML = (!S.rpVtasOk ? `<p class="muted rf-cargando">Leyendo las ventas mensuales de la ficha… (tarda 1 a 2 minutos; mientras tanto la propuesta usa solo el reporte y no se puede pasar a la lista)</p>` : "") +
    sucs.map(r => { const l = todos.filter(x => x.r === r), si = l.filter(x => rfQf(x) > 0), lim = l.filter(x => x.lim).length;
      return `<button type="button" class="card ent-card${S.rf.suc === rpKey(r) ? " act" : ""}" data-rfsuc="${esc(rpKey(r))}"><b>${esc(rpNomSuc(r))}</b>${(o => o.propio ? `<small class="muted">se acaban en ${o.T ? o.T + " d" : "todos"} · cubrir ${o.N} d</small>` : "")(rfTNde(rfSucNom(r)))}<small>Atender <b>${nf(si.length)}</b> productos · ${nf(si.reduce((a, x) => a + rfQf(x), 0))} unidades${lim ? ` · <span class="rojo-t">${lim} repartidos</span>` : ""}</small></button>`; }).join("");
  const v = rfVisibles(), uno = !!S.rf.suc || sucs.length === 1;
  $("rfTabla").innerHTML = `<thead><tr>${uno ? "" : "<th>Sucursal</th>"}<th>Código</th><th>Medicamento</th><th class="der" title="Lo que propone el reporte final (puede cambiarlo)">Atender</th><th class="der" title="Stock de hoy (último kardex)">Stock sucursal</th><th class="der" title="Stock de droguería del último kardex">Droguería</th><th title="Urgencias, comunicados de droguería, respuestas y comentarios de la sucursal, bloqueos, reemplazos, recepción… (las mismas de arriba)">Notas y comentarios</th><th class="der" title="Lo que hoy está en «Lo que se va a entregar»">En la lista</th><th>Laboratorio</th><th class="der" title="Vendió − stock, del reporte">Reporte</th><th class="der">Su Excel</th><th title="3 meses anteriores y el mes en curso por semanas">Ventas</th><th class="der" title="Venta estimada por mes (con la que se calcula)">Venta/mes</th><th class="der">Le dura</th><th>Por qué</th></tr></thead><tbody>` +
    (v.length ? v.slice(0, 1500).map(x => { const k = rfKey(x), ed = S.rfEd.has(k), qf = rfQf(x), dura = x.d > 0 ? Math.round(x.stock / x.d) : null;
      return `<tr class="${x.forz ? "rf-forz " : ""}${x.lim ? "rf-lim" : ""}">${uno ? "" : `<td><b>${esc(rpNomSuc(x.r))}</b></td>`}<td><code>${esc(x.c)}</code></td><td><a href="#" class="rp-fp" data-fichap="${esc(x.c)}" data-fichaf="${esc(x.suc || "")}"><b>${esc(x.n)}</b></a>${auxDe(x.c, x.l) ? ` <span class="chip azul">Aux. ${auxDe(x.c, x.l)}</span>` : ""}</td><td class="der rf-at"><input type="number" min="0" step="1" class="rf-in${ed ? " ed" : ""}" data-rfed="${esc(k)}" value="${qf}" title="Propuesta: ${x.prop}">${ed ? `<button type="button" class="ab-x rp-desh" data-rfreset="${esc(k)}" title="Volver a la propuesta (${x.prop})">↺</button>` : ""}</td><td class="der">${n2(x.stock)}${x.stockRep != null && Math.abs(x.stockRep - x.stock) > 0.01 ? `<small class="rp-hoy" title="En el reporte decía ${n2(x.stockRep)}">rep. ${n2(x.stockRep)}</small>` : ""}</td><td class="der">${x.drog == null ? "…" : x.drog >= 1 ? `<b>${n2(x.drog)}</b>` : `<span class="rojo-t">${n2(x.drog)}</span>`}</td><td class="rp-notas">${rpNotas(x.suc || "", x.c).map(n => `<div class="rp-nota ${n.k}">${esc(n.t)}${n.q ? ` <small>${esc(n.q)}</small>` : ""}</div>`).join("")}</td><td class="der ${qf !== x.hoy ? "rf-dif" : ""}">${nf(x.hoy)}</td><td>${esc(x.l)}</td>
        <td class="der">${x.venta != null ? nf(x.qr) : '<span class="muted">–</span>'}</td><td class="der">${x.qe == null ? '<span class="muted">–</span>' : nf(x.qe)}</td><td class="rp-vtas">${rpVentasTxt(x.c, x.suc)}</td>
        <td class="der">${n2(x.d * 30.4)}${x.dem.sube ? ' <span class="rf-up" title="Este mes va más rápido">↑</span>' : x.dem.baja ? ' <span class="rf-dn" title="Este mes va más lento">↓</span>' : ""}</td>
        <td class="der">${dura == null ? '<span class="muted">·</span>' : `<span class="${dura < 7 ? "rojo-t" : ""}">${nf(dura)} d</span>`}</td>
        <td class="rf-pq">${esc(rfPorque(x))}</td></tr>`; }).join("") + (v.length > 1500 ? `<tr class="vacia"><td colspan="15">… y ${nf(v.length - 1500)} más (use los filtros o el Excel)</td></tr>` : "")
      : `<tr class="vacia"><td colspan="15">Nada con estos filtros.</td></tr>`) + "</tbody>";
}
$("rfSuc").addEventListener("change", e => { S.rf.suc = e.target.value; pintarRf(); });
$("rfRes").addEventListener("click", e => { const b = e.target.closest("[data-rfsuc]"); if (!b) return; S.rf.suc = S.rf.suc === b.dataset.rfsuc ? "" : b.dataset.rfsuc; pintarRf(); });
$("rfVer").addEventListener("change", e => { S.rf.ver = e.target.value; pintarRf(); });
$("rfQ").addEventListener("input", e => { S.rf.q = e.target.value; rfLuego(); });
const rfGuardarTN = () => { try { localStorage.setItem("rfTN", JSON.stringify(S.rf.tn || {})); } catch {} };
// con una sucursal elegida, el valor queda solo para ella; con «Todas», cambia el general
const rfPonTN = (k, v) => { const sr = rfSelR(); if (sr) { const nom = rfSucNom(sr); S.rf.tn ||= {}; (S.rf.tn[nom] ||= {})[k] = v; rfGuardarTN(); }
  else { S.rf[k] = v; try { localStorage.setItem("rf" + k, v); } catch {} } pintarRf(); };
const rfPonN = v => rfPonTN("N", Math.max(1, Math.min(180, Math.round(+v || 30))));
const rfPonR = v => { S.rf.R = Math.max(0, Math.min(60, Math.round(+v || 0))); try { localStorage.setItem("rfR", S.rf.R); } catch {} pintarRf(); };
const rfPonT = v => rfPonTN("T", Math.max(0, Math.min(180, Math.round(+v || 0))));
$("rfT").addEventListener("change", e => rfPonT(e.target.value)); $("rfN").addEventListener("change", e => rfPonN(e.target.value)); $("rfR").addEventListener("change", e => rfPonR(e.target.value));
$("rfBox").addEventListener("click", e => { const n = e.target.closest("[data-rfn]"); if (n) return rfPonN(n.dataset.rfn); const r = e.target.closest("[data-rfr]"); if (r) return rfPonR(r.dataset.rfr); const t = e.target.closest("[data-rft]"); if (t) return rfPonT(t.dataset.rft);
  if (e.target.closest("[data-rftnreset]")) { const sr = rfSelR(); if (sr) { delete S.rf.tn[rfSucNom(sr)]; rfGuardarTN(); pintarRf(); } return; }
  const z = e.target.closest("[data-rfreset]"); if (z) { S.rfEd.delete(z.dataset.rfreset); rfGuardarEd(); pintarRep(); } });
// mientras escribe la cantidad ya queda guardada (sin repintar la tabla)
$("rfTabla").addEventListener("input", e => { const i = e.target.closest("[data-rfed]"); if (!i || i.value === "") return; const x = (S.rf.res || []).find(y => rfKey(y) === i.dataset.rfed);
  const q = Math.max(0, Math.round(+i.value || 0)); if (x && q === x.prop) S.rfEd.delete(i.dataset.rfed); else S.rfEd.set(i.dataset.rfed, q); rfGuardarEd(); });
$("rfTabla").addEventListener("change", e => { const i = e.target.closest("[data-rfed]"); if (!i) return; const x = (S.rf.res || []).find(y => rfKey(y) === i.dataset.rfed);
  const q = i.value === "" ? null : Math.max(0, Math.round(+i.value || 0)); if (q == null || (x && q === x.prop)) S.rfEd.delete(i.dataset.rfed); else S.rfEd.set(i.dataset.rfed, q); rfGuardarEd();
  if (rpElMan(S.rpEleg?.get(i.dataset.rfed)) && q != null) { S.rpEleg.delete(i.dataset.rfed); if (!S.prev) rpGuardarEleg().catch(avisar); }
  pintarRep(); });
$("rfAplicar").addEventListener("click", async () => {
  if (!S.rpVtasOk) return toast("Espere: todavía se están leyendo las ventas mensuales (sin ellas la propuesta no está completa).");
  const l = rfVisibles().filter(x => rfQf(x) !== x.hoy);
  if (!l.length) return toast("Lo que está viendo ya coincide con «Lo que se va a entregar».");
  const si = l.filter(x => rfQf(x) > 0).length;
  if (!confirm(`¿Pasar ${l.length} producto${l.length === 1 ? "" : "s"} a «Lo que se va a entregar»?\n· ${si} con la cantidad del reporte final\n· ${l.length - si} en 0 (pasan a Eliminados)\nSe puede deshacer con «↺ Deshacer el último bloque».`)) return;
  const por = S.perfil?.nombre || S.perfil?.usuario || "", fecha = new Date().toISOString(), antes = [];
  for (const x of l) { const k = rfKey(x), q = rfQf(x); antes.push([k, S.rpEleg.get(k) || null]); S.rpEleg.set(k, { q, de: q > 0 ? "fin" : "del", n: x.n, l: x.l, por, fecha, bloque: "reporte final" }); S.rfEd.delete(k); }
  rfGuardarEd(); S.rpBlUlt = antes; pintarRep(); toast(`${l.length} productos pasados desde el reporte final`);
  if (!S.prev) try { await rpGuardarEleg(); } catch (x) { avisar(x); }
});
$("rfXls").addEventListener("click", () => {
  const l = rfVisibles(); if (!l.length) return toast("No hay nada para descargar con estos filtros.");
  const r2 = v => v == null ? "" : Math.round(v * 100) / 100;
  // solo lo que se va a atender: código, medicamento, laboratorio abreviado, auxiliar y cantidad (con la sucursal si son varias);
  // ordenado por sucursal, auxiliar (1, 2, 3… y al final los que no tienen), laboratorio y medicamento
  const varias = new Set(l.map(x => rpNomSuc(x.r))).size > 1;
  const filas = l.filter(x => rfQf(x) > 0).map(x => ({ x, a: auxDe(x.c, x.l) || 0 }))
    .sort((p, q) => rpNomSuc(p.x.r).localeCompare(rpNomSuc(q.x.r)) || (p.a || 99) - (q.a || 99) || p.x.l.localeCompare(q.x.l, "es") || p.x.n.localeCompare(q.x.n, "es"))
    .map(({ x, a }) => ({ ...(varias ? { Sucursal: rpNomSuc(x.r) } : {}), "Código": x.c, Medicamento: x.n, Laboratorio: labAbr(x.l), Auxiliar: auxTxt(a), Cantidad: rfQf(x) }));
  if (!filas.length) return toast("No hay nada que atender con estos filtros.");
  excelDe(filas, "Reporte final", "reporte_final_" + (S.rf.suc ? rpNomSuc(l[0].r) : "todas").toLowerCase().replace(/\W+/g, "_") + `_${(S.rf.suc ? l[0].N : S.rf.N)}d`);
});

/* ===================== vista previa: el administrador ve la página como la ve un usuario ===================== */
const nomUsr = u => `${u.nombre || u.usuario}${u.farmacia ? " · " + corto(u.farmacia) : ""} (${NOMBRE_ROL[u.rol] || u.rol})`;
function ponerPrevia(u) {
  S.prev = u ? { ...u, rol: String(u.rol || "").trim().toLowerCase() } : null;
  document.body.classList.toggle("en-previa", !!S.prev);
  $("prevBar").hidden = !S.prev; $("prevBtn").hidden = !!S.prev || S.perfil?.rol !== "admin";
  if (S.prev) $("prevTxt").textContent = `Vista previa: así ve la página ${nomUsr(S.prev)}, con sus módulos habilitados. No se guarda ningún cambio.`;
  $("uNombre").textContent = S.prev ? (S.prev.nombre || S.prev.usuario) + " (vista previa)" : (S.perfil.nombre || S.perfil.usuario);
  $("uRol").textContent = S.prev ? (S.prev.farmacia ? nombreFarm(S.prev.farmacia) : NOMBRE_ROL[S.prev.rol] || "") : "Abastecimiento";
  S.atSubSuc = null; S.atStkK = null;   // vuelve a leer lo de la sucursal elegida
  ir(S.vista && S.vista !== "vAdmin" && S.vista !== "vUsuarios" && misVistas().some(v => v.vista === S.vista) || S.vista === "vInicio" || S.vista === "vQuimico" ? S.vista : "vInicio");
}
$("prevBtn").addEventListener("click", () => {
  const us = S.usuarios.filter(u => !u.reemplazadoPor && u.activo !== false && String(u.rol || "").trim().toLowerCase() !== "admin")
    .sort((a, b) => (a.farmacia || "~").localeCompare(b.farmacia || "~") || (a.nombre || a.usuario).localeCompare(b.nombre || b.usuario));
  $("prevSuc").innerHTML = us.map(u => `<option value="${esc(u.uid)}">${esc(nomUsr(u))}</option>`).join("") || '<option value="">No hay usuarios</option>';
  $("prevDlg").showModal();
});
$("prevDlg").addEventListener("click", e => {
  if (e.target.closest("[data-cerrar-dlg]") || e.target === $("prevDlg")) return $("prevDlg").close();
  if (e.target.closest("#prevOk")) { const u = S.usuarios.find(x => x.uid === $("prevSuc").value); if (!u) return; $("prevDlg").close(); ponerPrevia(u); }
});
$("prevSalir").addEventListener("click", () => ponerPrevia(null));

// los avisos de los costados empiezan debajo de la cabecera (que puede ocupar 2 o 3 líneas con muchos módulos)
new ResizeObserver(() => document.documentElement.style.setProperty("--alto-top", ($("top").hidden ? 0 : $("top").getBoundingClientRect().bottom) + "px")).observe($("top"));
addEventListener("scroll", () => document.documentElement.style.setProperty("--alto-top", ($("top").hidden ? 0 : Math.max(0, $("top").getBoundingClientRect().bottom)) + "px"), { passive: true });

/* ===================== evaluación de sucursales ===================== */
// Indicadores de stock (automáticos, del kardex publicado en red/eval) + lo que se califica en cada visita
// (rotulación, orden, limpieza, termómetro), la capacidad de almacén (calculadora de anaqueles) y la lista de BPA.
// Cada evaluación se guarda por fecha en evaluacion/{AAAA-MM-DD}: { s: { "ALMACEN X": {...} } }.
const EV_ITEMS = [["rotulacion", "Rotulación"], ["orden", "Orden"], ["limpieza", "Limpieza"], ["termometro", "Termómetro"]];
const EV_NOTA = { "": ["–", ""], c: ["Cumple", "verde"], p: ["Parcial", "amb"], n: ["No cumple", "rojo"] };
const EV_PUNTOS = { c: 100, p: 50, n: 0 };
const BPA = [
  ["Áreas obligatorias", ["Recepción", "Cuarentena", "Aprobados o almacenamiento", "Muestras de retención", "Baja o rechazados", "Devoluciones", "Embalaje y despacho", "Productos controlados", "Área administrativa"]],
  ["Infraestructura", ["Parihuelas, racks o estantes (nada en contacto directo con el piso)", "Temperatura de 20 a 25 °C (máx. 30 °C)", "Cadena de frío", "Termómetro con registro de temperatura", "Protegido de la luz y la humedad"]],
  ["Funcionamiento", ["Flujo sin interferencia de actividades operativas o administrativas", "Instalaciones limpias, con registros de limpieza", "Productos farmacéuticos, dispositivos médicos y sanitarios separados"]]];
const BPA_TOTAL = BPA.reduce((a, [, xs]) => a + xs.length, 0);
S.evFecha = hoyISO(); S.evMin = 15; S.evMax = 90; S.evDias = 365;
try { const g = JSON.parse(localStorage.getItem("ev_umbral") || "{}"); if (g.min) S.evMin = g.min; if (g.max) S.evMax = g.max; if (g.srd) S.evDias = g.srd; } catch {}
const sucsEval = () => FARMACIAS.filter(f => /^ALMACEN /.test(f) && (esAdmin() || !miFarm() || f === miFarm()));
async function cargarEval(forzar) {
  if (S.evCargando) { S.evOtra = Math.max(S.evOtra || 0, forzar ? 2 : 1); return; } S.evCargando = true;
  try {
    if (!S.evStock || forzar) { const d = await getDoc(doc(db, "red", "eval")); S.evStock = d.exists() ? d.data() : { s: {} }; }
    // detalle de cada sucursal (stock, venta diaria y días sin venta de cada producto): para elegir el periodo de «sin rotación»
    // se cargan las sucursales que falten (p. ej. después de salir de la vista previa de un químico, que solo trae la suya)
    if (!S.evR || forzar) { S.evR = {}; S.evRVisto = new Set(); }
    const faltan = sucsEval().filter(f => !S.evRVisto.has(f));
    if (faltan.length) {
      faltan.forEach(f => S.evRVisto.add(f));
      await Promise.all(faltan.map(async f => { try { const d = await getDoc(doc(db, "red", "ev_" + f)); if (d.exists()) {
        const x = d.data(); S.evR[f] = { fin: x.fin || "", corte: x.corte, filas: String(x.r || "").split(",").filter(Boolean).map(t => { const [c, st, dd, m, v] = t.split("|"); return { c, st: +st, d: +dd, ds: x.u === "dias" ? +m : (+m >= 99 ? 99999 : +m * 30), v: +v }; }) };
      } } catch {} }));
    }
    if (!S.evFechas || forzar) { const q = await getDocs(collection(db, "evaluacion")); S.evDocs = new Map(q.docs.map(d => [d.id, d.data()])); S.evFechas = [...S.evDocs.keys()].sort().reverse(); }
  } catch (e) { S.evErr = textoError(e); S.evStock ??= { s: {} }; }
  S.evDocs ??= new Map(); S.evFechas ??= [];
  S.evCargando = false;
  if (S.evOtra) { const fz = S.evOtra === 2; S.evOtra = 0; return cargarEval(fz); }   // se pidió otra carga mientras esta corría
  if (S.vista === "vEval") pintarEval();
}
// los 5 indicadores de stock de una sucursal (% de productos), con los días mínimo y máximo elegidos
function stockEval(f) {
  const R = S.evR?.[f];
  if (R) {   // con el detalle: «sin rotación» = tiene stock y no vendió en los últimos S.evDias días
    const n = { normo: 0, sobre: 0, sub: 0, sr: 0, de: 0 }, v = { normo: 0, sobre: 0, sub: 0, sr: 0 }; let dem = 0;
    for (const x of R.filas) {
      if (x.d > 0) dem++;
      if (x.st > 0 && x.ds > S.evDias) { n.sr++; v.sr += x.v; continue; }
      if (x.d > 0 && x.st <= 0) { n.de++; continue; }
      if (!(x.st > 0)) continue;
      const dias = x.d > 0 ? x.st / x.d : 9999, k = dias < S.evMin ? "sub" : dias > S.evMax ? "sobre" : "normo"; n[k]++; v[k] += x.v;
    }
    const tot = n.normo + n.sobre + n.sub + n.sr + n.de, pc = k => tot ? n[k] / tot * 100 : 0;
    return { n, v, tot, p: { normo: pc("normo"), sobre: pc("sobre"), sub: pc("sub"), sr: pc("sr"), de: pc("de") }, disp: dem ? (1 - n.de / dem) * 100 : null };
  }
  const e = S.evStock?.s?.[f]; if (!e) return null;
  const n = { normo: 0, sobre: 0, sub: 0, sr: e.sr || 0, de: e.de || 0 }, v = { normo: 0, sobre: 0, sub: 0, sr: e.sv || 0 };
  for (const x of String(e.c || "").split(",").filter(Boolean)) {
    const [d, val] = x.split(":").map(Number), k = d < S.evMin ? "sub" : d > S.evMax ? "sobre" : "normo";
    n[k]++; v[k] += val || 0;
  }
  const tot = n.normo + n.sobre + n.sub + n.sr + n.de, pc = k => tot ? n[k] / tot * 100 : 0;
  const disp = e.dem ? (1 - n.de / e.dem) * 100 : null;
  return { n, v, tot, p: { normo: pc("normo"), sobre: pc("sobre"), sub: pc("sub"), sr: pc("sr"), de: pc("de") }, disp };
}
const nivelStock = p => p == null ? ["–", ""] : p >= 60 ? ["Adecuado", "verde"] : p >= 40 ? ["Regular", "amb"] : ["Deficiente", "rojo"];
const capacidad = c => c && c.largo && c.ancho && c.altura && c.anaqueles ? c.largo * c.ancho * c.altura * c.anaqueles : null;
const bpaPct = b => b ? Object.values(b).filter(Boolean).length / BPA_TOTAL * 100 : null;
const evDe = f => S.evDocs?.get(S.evFecha)?.s?.[f] || {};
const p1 = v => v == null ? "–" : (Math.round(v * 100) / 100).toLocaleString("es-PE", { maximumFractionDigits: 2 }) + " %";
function pintarEval() {
  const admin = esAdmin();
  $("evMin").value = S.evMin; $("evMax").value = S.evMax; $("evSRd").value = desdeSR(); $("evSRn").textContent = S.evDias + " días";
  const fechas = [...new Set([S.evFecha, ...(S.evFechas || [])])].sort().reverse();
  $("evFecha").innerHTML = fechas.map(f => `<option value="${f}" ${f === S.evFecha ? "selected" : ""}>${fDia(f)}${S.evDocs?.has(f) ? "" : " (nueva)"}</option>`).join("");
  $("evNueva").hidden = $("evGen").hidden = !admin;
  $("evInfo").innerHTML = S.evStock?.publicado ? `Indicadores de stock con el kardex al <b>${fmtF(S.evStock.corte)}</b> (publicado el ${fFecha(S.evStock.publicado)}) · por cantidad de productos.${Object.keys(S.evR || {}).length ? ` Haga clic en el % de disponibilidad o de sin rotación para ver laboratorios y productos.` : admin ? ` <b class="mal">Falta el detalle por sucursal: pulse «⚙ Generar detalle» para poder elegir el periodo y abrir laboratorios y productos.</b>` : ""}${(() => { const sin = admin && Object.keys(S.evR || {}).length ? sucsEval().filter(f => !S.evR[f]) : []; return sin.length ? ` <b class="mal">Sin detalle: ${sin.map(corto).join(", ")}. Pulse «⚙ Generar detalle».</b>` : ""; })()}`
    : "Los indicadores de stock aparecerán después de subir el kardex o abrir Atención a sucursales.";
  msg("evMsg", S.evErr || "", true);
  const filas = sucsEval().map(f => ({ f, st: stockEval(f), e: evDe(f) }));
  const celNota = (f, k, val) => admin ? `<select class="ev-sel ${EV_NOTA[val || ""][1]}" data-evf="${esc(f)}" data-evk="${k}">${Object.entries(EV_NOTA).map(([v, [t]]) => `<option value="${v}" ${v === (val || "") ? "selected" : ""}>${t}</option>`).join("")}</select>`
    : `<span class="chip ${EV_NOTA[val || ""][1]}">${EV_NOTA[val || ""][0]}</span>`;
  // químicos (y vista previa): solo disponibilidad y sin rotación de su sucursal
  document.querySelectorAll(".ev-adm").forEach(el => el.hidden = !admin);
  document.querySelectorAll(".ev-quim").forEach(el => el.hidden = admin);
  const celDisp = (f, st) => S.evR?.[f] ? `<button type="button" class="ev-lnk" data-evdisp="${esc(f)}" title="Ver lo desabastecido por laboratorio">${p1(st?.disp)}</button>` : p1(st?.disp);
  const celSR = (f, st) => S.evR?.[f] ? `<button type="button" class="ev-lnk" data-evsr="${esc(f)}" title="Ver laboratorios y productos sin rotación">${p1(st?.p.sr)}</button>` : p1(st?.p.sr);
  if (!admin) {
    $("evTabla").innerHTML = `<thead><tr><th>Sucursal</th><th class="der">Disponibilidad</th><th class="der ev-r">Sin rotación</th></tr></thead><tbody>` +
      (filas.length ? filas.map(({ f, st }) => `<tr><td><b>${esc(corto(f))}</b></td><td class="der">${celDisp(f, st)}</td><td class="der ev-r">${celSR(f, st)}</td></tr>`).join("") : '<tr class="vacia"><td colspan="3">Sin datos de su sucursal.</td></tr>') + "</tbody>";
    $("evGraf").innerHTML = ""; return;
  }
  $("evTabla").innerHTML = `<thead><tr><th>Sucursal</th><th>Nivel de stockeo</th><th class="der">Capacidad de almacén</th>${EV_ITEMS.map(([, t]) => `<th>${t}</th>`).join("")}
      <th class="der">Disponibilidad</th><th class="der ev-n">Normostock</th><th class="der ev-s">Sobrestock</th><th class="der ev-b">Substock</th><th class="der ev-r">Sin rotación</th><th class="der ev-d">Desabastecido</th><th class="der">Cumplimiento de BPA</th><th></th></tr></thead><tbody>` +
    filas.map(({ f, st, e }) => { const nv = nivelStock(st?.p.normo), cap = capacidad(e.cap), bpa = bpaPct(e.bpa);
      return `<tr><td><b>${esc(corto(f))}</b></td><td><span class="chip ${nv[1]}">${nv[0]}</span></td><td class="der">${cap != null ? cap.toLocaleString("es-PE", { maximumFractionDigits: 2 }) + " m³" : "–"}</td>
        ${EV_ITEMS.map(([k]) => `<td>${celNota(f, k, e[k])}</td>`).join("")}
        <td class="der">${celDisp(f, st)}</td><td class="der ev-n">${p1(st?.p.normo)}</td><td class="der ev-s">${p1(st?.p.sobre)}</td><td class="der ev-b">${p1(st?.p.sub)}</td><td class="der ev-r">${celSR(f, st)}</td><td class="der ev-d">${p1(st?.p.de)}</td>
        <td class="der"><b>${p1(bpa)}</b></td><td><button class="btn sm" type="button" data-evdet="${esc(f)}">${admin ? "Capacidad y BPA" : "Ver detalle"}</button></td></tr>`; }).join("") + "</tbody>";
  // barras apiladas: cómo está el stock de cada sucursal
  const cols = [["normo", "Normostock", "#1E6B5F"], ["sobre", "Sobrestock", "#3d5a99"], ["sub", "Substock", "#B7791F"], ["sr", "Sin rotación", "#8a4f9e"], ["de", "Desabastecido", "#B4321C"]];
  $("evGraf").innerHTML = filas.some(x => x.st) ? `<div class="ev-ley">${cols.map(([, t, c]) => `<span><i style="background:${c}"></i>${t}</span>`).join("")}</div>` +
    filas.filter(x => x.st).sort((a, b) => b.st.p.normo - a.st.p.normo).map(({ f, st }) => `<div class="ev-barra"><span>${esc(corto(f))}</span><div>${cols.map(([k, t, c]) => st.p[k] ? `<i style="width:${st.p[k]}%;background:${c}" title="${t}: ${p1(st.p[k])} (${st.n[k]} productos)"></i>` : "").join("")}</div><b>${p1(st.p.normo)}</b></div>`).join("")
    : '<p class="muted">Aún no hay indicadores de stock publicados.</p>';
}
async function guardarEval(f, cambio) {
  const fecha = S.evFecha, actual = S.evDocs?.get(fecha) || { s: {} };
  const s = { ...actual.s, [f]: { ...(actual.s?.[f] || {}), ...cambio } };
  try {
    await setDoc(doc(db, "evaluacion", fecha), { s, fecha, porNombre: S.perfil.nombre || S.perfil.usuario, actualizado: serverTimestamp() }, { merge: true });
    S.evDocs.set(fecha, { ...actual, s }); if (!S.evFechas.includes(fecha)) S.evFechas = [fecha, ...S.evFechas].sort().reverse();
    toast("Evaluación guardada"); pintarEval();
  } catch (x) { toast(textoError(x)); }
}
$("evTabla").addEventListener("change", e => { const t = e.target.closest("[data-evk]"); if (t) guardarEval(t.dataset.evf, { [t.dataset.evk]: t.value }); });
$("evTabla").addEventListener("click", e => { const s = e.target.closest("[data-evsr]"); if (s) return abrirSR(s.dataset.evsr, "sr"); const dp = e.target.closest("[data-evdisp]"); if (dp) return abrirSR(dp.dataset.evdisp, "disp"); const b = e.target.closest("[data-evdet]"); if (b) abrirDetEval(b.dataset.evdet); });
// «Sin rotación» de una sucursal: primero por laboratorio, luego los productos del laboratorio elegido
// periodo de «sin rotación»: desde (corte − días) hasta el corte del kardex
const corteEv = () => String(Object.values(S.evR || {})[0]?.corte || S.evStock?.corte || hoyISO()).slice(0, 10);
const desdeSR = () => { const d = new Date(corteEv() + "T12:00:00"); d.setDate(d.getDate() - S.evDias); return d.toISOString().slice(0, 10); };
const ultVenta = x => { if (x.ds >= 99999) return "sin venta en lo guardado"; const d = new Date(corteEv() + "T12:00:00"); d.setDate(d.getDate() - x.ds); return "última venta " + fDia(d.toISOString().slice(0, 10)) + (x.ds > 90 ? " aprox." : ""); };
const conNombre = x => { const pc = prodCat(x.c); return { ...x, n: pc?.n || "Código " + x.c, lab: pc?.ln || "SIN LABORATORIO" }; };
// sr: con stock y sin venta en el periodo (por valor en soles) · disp: se venden y están en 0 (por cantidad de productos)
const filasSR = (f, tab) => (S.evR?.[f]?.filas || []).filter(x => tab === "disp" ? x.d > 0 && x.st <= 0 && !(x.st > 0 && x.ds > S.evDias) : x.st > 0 && x.ds > S.evDias).map(conNombre);
function abrirSR(f, tab, lab) {
  S.srF = f; S.srTab = tab || S.srTab || "sr"; S.srLab = lab || ""; const sr = S.srTab === "sr", st = stockEval(f), todas = filasSR(f, S.srTab);
  const peso = x => sr ? x.v : 1, tot = todas.reduce((a, x) => a + peso(x), 0), pc = (v, t) => t ? p1(v / t * 100) : "–";
  let h = `<h2>${esc(nombreFarm(f))}</h2>
    <div class="pd-per sr-tabs"><button type="button" class="pd-chip" data-srtab="disp" aria-pressed="${!sr}">Disponibilidad</button><button type="button" class="pd-chip" data-srtab="sr" aria-pressed="${sr}">Sin rotación</button></div>
    <div class="sr-cab"><span class="sr-bola ${sr ? "sr-r" : "sr-d"}" title="${sr ? "% de productos sin rotación" : "Disponibilidad"}">${p1(sr ? st?.p.sr : st?.disp)}</span>
      ${sr ? `<fieldset class="sr-per"><legend>Periodo</legend><input type="date" id="srDesde" value="${desdeSR()}" min="2020-01-01" max="${corteEv()}"> <span>a</span> <input type="date" value="${corteEv()}" disabled title="Fecha del kardex (el stock es de ese día)"></fieldset>
      <span class="sr-bola sr-dias">${nf(S.evDias)}<small>días</small></span>` : `<p class="muted">Productos que se venden en la sucursal y tienen stock 0 · kardex al ${fmtF(corteEv())}.</p>`}</div>`;
  if (!S.srLab) {
    const g = new Map(); for (const x of todas) { const a = g.get(x.lab) || { n: 0, v: 0, w: 0 }; a.n++; a.v += x.v; a.w += peso(x); g.set(x.lab, a); }
    const labs = [...g].sort((a, b) => b[1].w - a[1].w || b[1].n - a[1].n);
    h += `<div class="tabla-wrap"><table class="tabla"><thead><tr><th>Laboratorio</th><th class="der">%</th><th class="der">Productos</th>${sr ? '<th class="der">Soles</th>' : ""}</tr></thead><tbody>` +
      (labs.length ? labs.map(([l, a]) => `<tr class="clic" data-srlab="${esc(l)}"><td><b>${esc(l)}</b></td><td class="der">${pc(a.w, tot)}</td><td class="der">${nf(a.n)}</td>${sr ? `<td class="der">${solesR(a.v)}</td>` : ""}</tr>`).join("")
        : `<tr class="vacia"><td colspan="4">${sr ? "Ningún producto sin rotación en ese periodo." : "No hay productos desabastecidos."}</td></tr>`) +
      `</tbody><tfoot><tr><td><b>Total</b></td><td class="der"><b>${tot ? "100%" : "–"}</b></td><td class="der"><b>${nf(todas.length)}</b></td>${sr ? `<td class="der"><b>${solesR(tot)}</b></td>` : ""}</tr></tfoot></table></div>`;
  } else {
    const ps = todas.filter(x => x.lab === S.srLab).sort((a, b) => sr ? b.v - a.v : b.d - a.d), tl = ps.reduce((a, x) => a + peso(x), 0);
    h += `<p><button class="btn sm" type="button" id="srVolver">← Todos los laboratorios</button></p>
      <h3>Laboratorio ${esc(S.srLab)} <small class="muted">· ${pc(tl, tot)}</small></h3>
      <div class="tabla-wrap"><table class="tabla"><thead><tr><th>Producto</th>${sr ? '<th class="der">%</th><th class="der">Cantidad</th><th class="der">Soles</th>' : '<th class="der">Venta por día</th><th class="der">Stock</th>'}</tr></thead><tbody>` +
      ps.map(x => `<tr><td><b>${esc(x.n)}</b> <code>${esc(x.c)}</code><br><small class="muted">${ultVenta(x)}</small></td>${sr ? `<td class="der">${pc(x.v, tl)}</td><td class="der">${nf(x.st)}</td><td class="der">${solesR(x.v)}</td>` : `<td class="der">${nf(Math.round(x.d * 100) / 100)}</td><td class="der">0</td>`}</tr>`).join("") +
      (sr ? `</tbody><tfoot><tr><td><b>Total</b></td><td class="der"><b>100%</b></td><td class="der"><b>${nf(Math.round(ps.reduce((a, x) => a + x.st, 0) * 1000) / 1000)}</b></td><td class="der"><b>${solesR(tl)}</b></td></tr></tfoot>` : "</tbody>") + "</table></div>";
  }
  h += `<p><button class="btn" type="button" id="srXls"><svg width="18" height="18"><use href="#i-bajar"/></svg>Descargar Excel</button></p>`;
  $("srDlgC").innerHTML = h; if (!$("srDlg").open) $("srDlg").showModal();
}
$("srDlg").addEventListener("click", e => {
  if (e.target.closest("[data-cerrar-dlg]") || e.target === $("srDlg")) return $("srDlg").close();
  const t = e.target.closest("[data-srtab]"); if (t) return abrirSR(S.srF, t.dataset.srtab);
  const l = e.target.closest("[data-srlab]"); if (l) return abrirSR(S.srF, S.srTab, l.dataset.srlab);
  if (e.target.closest("#srVolver")) return abrirSR(S.srF, S.srTab);
  if (e.target.closest("#srXls")) { const sr = S.srTab === "sr";
    excelDe(filasSR(S.srF, S.srTab).sort((a, b) => a.lab.localeCompare(b.lab) || b.v - a.v).map(x => ({ Sucursal: corto(S.srF), Laboratorio: x.lab, Código: x.c, Producto: x.n,
      ...(sr ? { Cantidad: x.st, "Soles (costo)": x.v } : { "Venta por día": Math.round(x.d * 100) / 100 }), "Última venta": ultVenta(x) })),
      sr ? "Sin rotación" : "Desabastecidos", sr ? `sin_rotacion_${corto(S.srF)}_${desdeSR()}_a_${corteEv()}` : `desabastecidos_${corto(S.srF)}_${corteEv()}`); }
});
const ponerDesde = v => { if (!v) return; S.evDias = Math.max(1, Math.round((new Date(corteEv() + "T12:00:00") - new Date(v + "T12:00:00")) / 864e5)); guardarUmbral(); pintarEval(); };
$("srDlg").addEventListener("change", e => { if (e.target.id !== "srDesde") return; ponerDesde(e.target.value); abrirSR(S.srF, S.srTab, S.srLab); });
const guardarUmbral = () => { try { localStorage.setItem("ev_umbral", JSON.stringify({ min: S.evMin, max: S.evMax, srd: S.evDias })); } catch {} };
$("evSRd").addEventListener("change", e => ponerDesde(e.target.value));
$("evFecha").addEventListener("change", e => { S.evFecha = e.target.value; pintarEval(); });
$("evNueva").addEventListener("click", () => { const f = prompt("Fecha de la nueva evaluación (AAAA-MM-DD):", hoyISO()); if (f && /^\d{4}-\d{2}-\d{2}$/.test(f)) { S.evFecha = f; pintarEval(); } });
["evMin", "evMax"].forEach(id => $(id).addEventListener("change", () => {
  S.evMin = Math.max(1, +$("evMin").value || 15); S.evMax = Math.max(S.evMin + 1, +$("evMax").value || 90);
  guardarUmbral();
  pintarEval();
}));
$("evAct").addEventListener("click", () => cargarEval(true));
// detalle de una sucursal: calculadora de capacidad y lista de BPA
function abrirDetEval(f) {
  const e = evDe(f), c = e.cap || { largo: 1.2, ancho: 0.5, altura: 1.5, anaqueles: 10 }, admin = esAdmin(), st = stockEval(f);
  let k = 0;
  $("evDetC").innerHTML = `<h2>${esc(nombreFarm(f))} · evaluación del ${fDia(S.evFecha)}</h2>
    ${st ? `<p class="muted">Productos con stock o con venta: ${nf(st.tot)} · Normostock ${st.n.normo} · Sobrestock ${st.n.sobre} (S/ ${nf(Math.round(st.v.sobre))}) · Substock ${st.n.sub} · Sin rotación ${st.n.sr} (S/ ${nf(Math.round(st.v.sr))}) · Desabastecido ${st.n.de}</p>` : ""}
    <h3>Capacidad de almacenamiento</h3>
    <div class="ev-cap">${[["largo", "Largo del anaquel (m)"], ["ancho", "Ancho del anaquel (m)"], ["altura", "Altura máx. de apilamiento (m)"], ["anaqueles", "N° de anaqueles o parihuelas"]].map(([kk, t]) =>
      `<label class="campo"><span class="lbl">${t}</span><input type="number" step="0.01" min="0" data-cap="${kk}" value="${c[kk] ?? ""}" ${admin ? "" : "disabled"}></label>`).join("")}</div>
    <p>Área por anaquel: <b id="evArea"></b> · Volumen útil por anaquel: <b id="evVol"></b> · <b>Total: <span id="evTot"></span></b></p>
    <h3>Cumplimiento de BPA <span class="muted" id="evBpaPct"></span></h3>
    ${BPA.map(([g, xs]) => `<div class="ev-bpa"><b>${g}</b>${xs.map(t => { const i = "b" + (k++); return `<label class="check"><input type="checkbox" data-bpa="${i}" ${e.bpa?.[i] ? "checked" : ""} ${admin ? "" : "disabled"}> ${esc(t)}</label>`; }).join("")}</div>`).join("")}
    <label class="campo"><span class="lbl">Observaciones</span><textarea id="evObs" rows="2" ${admin ? "" : "disabled"}>${esc(e.obs || "")}</textarea></label>
    ${admin ? `<div class="botones-fila"><button class="btn primario" type="button" id="evGuardar" data-f="${esc(f)}">Guardar</button><button class="btn" type="button" data-cerrar-dlg>Cancelar</button></div>` : ""}`;
  calcCap(); $("evDet").showModal();
}
function calcCap() {
  const v = k => +($("evDetC").querySelector(`[data-cap="${k}"]`)?.value || 0);
  const area = v("largo") * v("ancho"), vol = area * v("altura"), n2 = x => x.toLocaleString("es-PE", { maximumFractionDigits: 2 });
  $("evArea").textContent = n2(area) + " m²"; $("evVol").textContent = n2(vol) + " m³"; $("evTot").textContent = n2(vol * v("anaqueles")) + " m³";
  const ch = [...$("evDetC").querySelectorAll("[data-bpa]")]; $("evBpaPct").textContent = "· " + p1(ch.filter(x => x.checked).length / BPA_TOTAL * 100);
}
$("evDet").addEventListener("input", calcCap);
$("evDet").addEventListener("change", calcCap);
$("evDet").addEventListener("click", e => {
  if (e.target.closest("[data-cerrar-dlg]") || e.target === $("evDet")) return $("evDet").close();
  const g = e.target.closest("#evGuardar"); if (!g) return;
  const C = $("evDetC"), cap = Object.fromEntries(["largo", "ancho", "altura", "anaqueles"].map(k => [k, +C.querySelector(`[data-cap="${k}"]`).value || 0]));
  const bpa = Object.fromEntries([...C.querySelectorAll("[data-bpa]")].map(x => [x.dataset.bpa, x.checked]));
  guardarEval(g.dataset.f, { cap, bpa, obs: $("evObs").value.trim().slice(0, 500) }); $("evDet").close();
});
$("evXls").addEventListener("click", () => {
  const datos = sucsEval().map(f => { const st = stockEval(f), e = evDe(f), r2 = v => v == null ? "" : Math.round(v * 100) / 100;
    if (!esAdmin()) return { Sucursal: corto(f), "Disponibilidad %": r2(st?.disp), "Sin rotación %": r2(st?.p.sr), "Sin venta desde": desdeSR() };
    return { Sucursal: corto(f), "Nivel de stockeo": nivelStock(st?.p.normo)[0], "Capacidad de almacén (m³)": r2(capacidad(e.cap)),
      ...Object.fromEntries(EV_ITEMS.map(([k, t]) => [t, EV_NOTA[e[k] || ""][0]])), "Disponibilidad %": r2(st?.disp),
      "Normostock %": r2(st?.p.normo), "Sobrestock %": r2(st?.p.sobre), "Substock %": r2(st?.p.sub), "Sin rotación %": r2(st?.p.sr), "Desabastecido %": r2(st?.p.de),
      "Total %": st ? 100 : "", "Cumplimiento de BPA %": r2(bpaPct(e.bpa)), Observaciones: e.obs || "" }; });
  excelDe(datos, "Evaluación", "evaluacion_" + S.evFecha);
});

/* ===================== compras por laboratorio ===================== */
// red/compras (se publica con las listas): { m: ["2024-11", …], lab: { "AC FARMA": "soles,soles,…" } }
// La participación de cada laboratorio es su compra del mes / la compra total del mes.
S.cpLab = ""; S.cpVer = "pct"; S.cpDesde = ""; S.cpHasta = "";
async function cargarCompras(forzar) {
  if (S.cpCargando || (S.cp && !forzar)) return; S.cpCargando = true;
  try {
    const [d, r] = await Promise.all([getDoc(doc(db, "red", "compras")), getDoc(doc(db, "red", "compras_rep")).catch(() => null)]);
    S.cp = d.exists() ? d.data() : { m: [], lab: {} }; S.cpRep = r?.exists() ? r.data() : { m: {} }; S.cpErr = "";
  }
  catch (e) { S.cpErr = textoError(e); S.cp = { m: [], lab: {} }; S.cpRep = { m: {} }; }
  S.cpCargando = false; if (S.vista === "vCompL") pintarCompras();
}
const MES_L = m => { const [y, mo] = m.split("-"); return ["Ene", "Feb", "Mar", "Abr", "May", "Jun", "Jul", "Ago", "Set", "Oct", "Nov", "Dic"][+mo - 1] + "-" + y.slice(2); };
const solesR = v => "S/ " + Math.round(v).toLocaleString("es-PE");
// Une lo calculado con el kardex (red/compras) y los meses subidos del reporte del sistema (red/compras_rep), que mandan.
function compUnidas() {
  const K = S.cp || { m: [], lab: {} }, R = S.cpRep?.m || {}, km = K.m || [];
  const meses = [...new Set([...km, ...Object.keys(R)])].sort(), lab = {};
  for (const [l, t] of Object.entries(K.lab || {})) String(t).split(",").forEach((v, i) => { if (+v && !R[km[i]]) (lab[l] ??= {})[km[i]] = +v; });
  for (const [mes, j] of Object.entries(R)) { let o = {}; try { o = JSON.parse(j); } catch {} for (const [l, v] of Object.entries(o)) if (+v) (lab[l] ??= {})[mes] = +v; }
  return { m: meses, lab: Object.fromEntries(Object.entries(lab).map(([l, o]) => [l, meses.map(m => o[m] || 0).join(",")])), rep: new Set(Object.keys(R)) };
}
function datosCompras() {
  const C = compUnidas(), todos = C.m || [];
  // toda la historia: desde el primer mes con compras hasta el último
  const tot0 = todos.map((_, i) => Object.values(C.lab || {}).reduce((a, t) => a + Math.max(0, +String(t).split(",")[i] || 0), 0));
  const i0 = Math.max(0, tot0.findIndex(v => v > 0)), i1 = Math.max(i0, tot0.findLastIndex(v => v > 0)), meses = todos.slice(i0, i1 + 1);
  S.cpDesde = meses[0] || ""; S.cpHasta = meses[meses.length - 1] || "";
  const labs = Object.entries(C.lab || {}).map(([l, t]) => { const v = String(t).split(",").map(Number).slice(i0, i1 + 1); return { l, v, tot: v.reduce((a, x) => a + Math.max(0, x), 0) }; })
    .filter(x => x.tot > 0).sort((a, b) => b.tot - a.tot);
  const totMes = meses.map((_, j) => labs.reduce((a, x) => a + Math.max(0, x.v[j]), 0)), tot = totMes.reduce((a, x) => a + x, 0);
  return { meses, labs, totMes, tot, rep: C.rep };
}
function pintarCompras() {
  const C = S.cp; msg("cpMsg", S.cpErr || "", true);
  if (!C) { $("cpTabla").innerHTML = '<tbody><tr class="vacia"><td>Cargando…</td></tr></tbody>'; return; }
  $("cpCalc").hidden = $("cpRep").hidden = !esAdmin();
  if (!C.m?.length && !Object.keys(S.cpRep?.m || {}).length) { $("cpInfo").textContent = esAdmin() ? "Aún no hay compras calculadas: pulsa «Calcular compras ahora» (usa el kardex que ya está guardado)." : "Las compras aparecerán cuando Abastecimiento las calcule."; $("cpTabla").innerHTML = ""; $("cpGraf").innerHTML = ""; return; }
  $("cpCalc").hidden = $("cpDiag").hidden = !esAdmin();
  const D = datosCompras();
  $("cpInfo").textContent = "";
  if (!S.cpLab || !D.labs.some(x => x.l === S.cpLab)) S.cpLab = D.labs[0]?.l || "";
  if (document.activeElement !== $("cpQ")) $("cpQ").value = S.cpQ2 || "";
  document.querySelectorAll("[data-cpver]").forEach(b => b.setAttribute("aria-pressed", b.dataset.cpver === S.cpVer));
  const pct = (v, t) => t ? v / t * 100 : 0, fP = v => (Math.round(v * 10) / 10).toLocaleString("es-PE") + "%";
  // gráfico del laboratorio elegido: barras por mes con su % de las compras (eje desde 0)
  const x = D.labs.find(a => a.l === S.cpLab);
  if (x) {
    const vals = D.meses.map((_, j) => S.cpVer === "pct" ? pct(Math.max(0, x.v[j]), D.totMes[j]) : Math.max(0, x.v[j]));
    // barras agrupadas: un grupo por mes (Ene…Dic) y dentro una barra por año, cada año de un color
    const anios = [...new Set(D.meses.map(m => m.slice(0, 4)))].sort(), nums = [...new Set(D.meses.map(m => +m.slice(5)))].sort((a, b) => a - b);
    const COL_ANIO = ["#1F77B4", "#FF7F0E", "#2CA02C", "#8a4f9e", "#B4321C"], colA = a => COL_ANIO[anios.indexOf(a) % COL_ANIO.length];
    const valDe = (a, mo) => { const j = D.meses.indexOf(`${a}-${String(mo).padStart(2, "0")}`); return j < 0 ? null : vals[j]; };
    const MES_N = ["Ene", "Feb", "Mar", "Abr", "May", "Jun", "Jul", "Ago", "Set", "Oct", "Nov", "Dic"];
    const mx = Math.max(...vals, 0.0001) * 1.18, W = Math.max(760, nums.length * (anios.length * 24 + 18)), H = 320, L = 60, B = 40, T = 30;
    const gw = (W - L - 10) / nums.length, bw = Math.min(46, (gw * 0.8) / anios.length), y = v => T + (H - T - B) * (1 - v / mx);
    let g = "";
    for (let k = 0; k <= 4; k++) { const v = mx * k / 4, yy = y(v); g += `<line x1="${L}" x2="${W - 6}" y1="${yy}" y2="${yy}" stroke="#eceff3"/><text x="${L - 6}" y="${yy + 4}" text-anchor="end" class="ax">${S.cpVer === "pct" ? fP(v) : solesR(v)}</text>`; }
    nums.forEach((mo, gi) => {
      const x0 = L + gi * gw + (gw - bw * anios.length) / 2;
      anios.forEach((a, ai) => { const v = valDe(a, mo); if (v == null) return; const bx = x0 + ai * bw, j = D.meses.indexOf(`${a}-${String(mo).padStart(2, "0")}`);
        g += `<rect x="${bx + 1}" y="${y(v)}" width="${bw - 2}" height="${Math.max(0, y(0) - y(v))}" fill="${colA(a)}"><title>${MES_L(D.meses[j])}: ${fP(pct(Math.max(0, x.v[j]), D.totMes[j]))} · ${solesR(x.v[j])} de ${solesR(D.totMes[j])}</title></rect>`
          + (v > 0 ? `<text x="${bx + bw / 2}" y="${y(v) - 5}" text-anchor="middle" class="val" style="font-size:${bw < 26 ? 9.5 : 11}px">${S.cpVer === "pct" ? fP(v) : solesR(v)}</text>` : ""); });
      g += `<text x="${L + gi * gw + gw / 2}" y="${H - B + 20}" text-anchor="middle" class="ax mes">${MES_N[mo - 1]}</text>`;
    });
    g += `<line x1="${L}" x2="${W - 6}" y1="${y(0)}" y2="${y(0)}" stroke="#334"/>`;
    const ley = anios.map(a => `<span><i style="background:${colA(a)}"></i>${a}</span>`).join("");
    $("cpGraf").innerHTML = `<h3>${esc(x.l)} <small class="muted">· ${fP(pct(x.tot, D.tot))} de las compras de ${MES_L(D.meses[0])} a ${MES_L(D.meses[D.meses.length - 1])} (${solesR(x.tot)})</small></h3><div class="ev-ley">${ley}</div><div class="cp-scroll"><svg viewBox="0 0 ${W} ${H}" class="cp-svg" style="min-width:${Math.min(W, 1400)}px">${g}</svg></div>`;
  } else $("cpGraf").innerHTML = '<p class="muted">Sin compras en ese periodo.</p>';
  // tabla: cada laboratorio con su % de cada mes; al final el total (100 %)
  const q = norm(S.cpQ2 || "").trim();
  const filas = D.labs.filter(a => !q || q.split(/\s+/).every(w => norm(a.l).includes(w)));
  const celda = (v, t) => S.cpVer === "pct" ? (v > 0 ? fP(pct(v, t)) : "–") : (v ? solesR(v) : "–");
  $("cpTabla").innerHTML = `<thead><tr><th>Laboratorio</th>${D.meses.map(m => `<th class="der"${D.rep.has(m) ? ' title="Del reporte del sistema"' : ""}>${MES_L(m)}${D.rep.has(m) ? " 📄" : ""}</th>`).join("")}<th class="der">Periodo</th></tr></thead><tbody>` +
    filas.slice(0, S.cpMostrar || 100).map(a => `<tr class="clic${a.l === S.cpLab ? " cp-sel" : ""}" data-cplab="${esc(a.l)}"><td><b>${esc(a.l)}</b></td>${a.v.map((v, j) => `<td class="der">${celda(Math.max(0, v), D.totMes[j])}</td>`).join("")}<td class="der"><b>${celda(a.tot, D.tot)}</b></td></tr>`).join("") +
    `</tbody><tfoot><tr><td><b>Compras</b></td>${D.totMes.map(t => `<td class="der"><b>${S.cpVer === "pct" ? (t ? "100%" : "–") : solesR(t)}</b></td>`).join("")}<td class="der"><b>${S.cpVer === "pct" ? "100%" : solesR(D.tot)}</b></td></tr></tfoot>`;
  $("cpMas").innerHTML = filas.length > (S.cpMostrar || 100) ? `<button class="btn" type="button" id="cpMasBtn">Ver más (de ${filas.length})</button>` : "";
}
// buscador de laboratorio: se escribe y aparecen los que coinciden (con su % del periodo)
function resLabs() {
  const q = norm($("cpQ").value).trim(), box = $("cpRes"), D = datosCompras();
  const r = D.labs.filter(a => !q || q.split(/\s+/).every(w => norm(a.l).includes(w))).slice(0, 15);
  box.innerHTML = r.length ? r.map(a => `<button type="button" data-cpsel="${esc(a.l)}"><b>${esc(a.l)}</b> <small>${D.tot ? (Math.round(a.tot / D.tot * 1000) / 10).toLocaleString("es-PE") + "% · " : ""}${solesR(a.tot)}</small></button>`).join("")
    : '<small class="muted" style="padding:8px;display:block">Ningún laboratorio con ese nombre.</small>';
  box.hidden = false;
}
// un solo buscador: lo escrito filtra la tabla y el gráfico pasa al primer laboratorio que coincide
$("cpQ").addEventListener("input", () => {
  S.cpQ2 = $("cpQ").value; const q = norm(S.cpQ2).trim();
  const m = q && datosCompras().labs.find(a => q.split(/\s+/).every(w => norm(a.l).includes(w)));
  if (m && !(S.cpLab && q.split(/\s+/).every(w => norm(S.cpLab).includes(w)))) S.cpLab = m.l;
  pintarCompras(); resLabs();
});
$("cpQ").addEventListener("focus", resLabs);
const elegirLab = l => { S.cpLab = S.cpQ2 = l; $("cpRes").hidden = true; $("cpQ").value = l; $("cpQ").blur(); pintarCompras(); };
$("cpQ").addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); const b = $("cpRes").querySelector("[data-cpsel]"); if (b) elegirLab(b.dataset.cpsel); } else if (e.key === "Escape") $("cpRes").hidden = true; });
$("cpRes").addEventListener("mousedown", e => { const b = e.target.closest("[data-cpsel]"); if (!b) return; e.preventDefault(); elegirLab(b.dataset.cpsel); });
$("cpQ").addEventListener("blur", () => setTimeout(() => { $("cpRes").hidden = true; }, 150));
$("cpVerBox").addEventListener("click", e => { const b = e.target.closest("[data-cpver]"); if (b) { S.cpVer = b.dataset.cpver; pintarCompras(); } });
$("cpTabla").addEventListener("click", e => { const r = e.target.closest("[data-cplab]"); if (r) { S.cpLab = r.dataset.cplab; pintarCompras(); scrollTo({ top: 0, behavior: "smooth" }); } });
$("cpMas").addEventListener("click", e => { if (e.target.closest("#cpMasBtn")) { S.cpMostrar = (S.cpMostrar || 100) + 100; pintarCompras(); } });
$("cpAct").addEventListener("click", () => cargarCompras(true));
// Reporte «Compras por Laboratorio» del sistema (.XLS, Establecimiento TODOS): cada mes que cubre reemplaza al del kardex.
// red/compras_rep = { m: { "2026-08": '{"LAB": soles, …}' }, sub: { "2026-08": "fecha de subida" } }
function leerReporteCompras(rows) {
  const txt = rows.map(r => r.join(" ")).join("\n");
  const rg = txt.match(/Desde\s+Fecha\s*:\s*(\d{1,2})-(\d{1,2})-(\d{4})\s+Hasta\s+Fecha\s*:\s*(\d{1,2})-(\d{1,2})-(\d{4})/i);
  if (!/Compras\s+por\s+Laboratorio/i.test(txt) || !rg) throw new Error("no parece el reporte «Compras por Laboratorio» (no encuentro «Desde Fecha … Hasta Fecha»).");
  const desde = `${rg[3]}-${rg[2].padStart(2, "0")}`, hasta = `${rg[6]}-${rg[5].padStart(2, "0")}`, meses = {};
  for (let m = desde; m <= hasta; ) { meses[m] = {}; const [y, mo] = m.split("-").map(Number); m = mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, "0")}`; }
  let lab = "", filas = 0, total = 0;
  for (const r of rows) {
    const v = r.filter(c => c !== "" && c != null);
    if (/^Laboratorio\s*:?\s*$/i.test(String(v[0] || "").trim()) && v[1]) { lab = String(v[1]).trim(); continue; }
    if (typeof v[0] !== "number" || v.length < 8 || !lab) continue;
    const f = v[1]; let mes = "";
    if (typeof f === "number") mes = new Date(Math.round((f - 25569) * 864e5)).toISOString().slice(0, 7);
    else { const x = String(f).match(/(\d{1,2})[-\/](\d{1,2})[-\/](\d{4})/); if (x) mes = `${x[3]}-${x[2].padStart(2, "0")}`; }
    mes = mes < desde ? desde : mes > hasta || !mes ? hasta : mes;   // la fecha del documento manda (es el filtro del reporte)
    const parcial = +v[v.length - 1] || 0; meses[mes][lab] = Math.round(((meses[mes][lab] || 0) + parcial) * 100) / 100; filas++; total += parcial;
  }
  if (!filas) throw new Error("no encontré filas de compras en el archivo.");
  return { desde, hasta, meses, filas, total };
}
$("cpRep").addEventListener("click", () => $("cpRepF").click());
$("cpRepF").addEventListener("change", async e => {
  const f = e.target.files[0]; e.target.value = ""; if (!f) return;
  msg("cpMsg", "Leyendo el reporte…");
  try {
    XLSX ??= await import("https://cdn.jsdelivr.net/npm/xlsx@0.18.5/+esm");
    const wb = XLSX.read(await f.arrayBuffer(), { type: "array" }), sh = wb.Sheets[wb.SheetNames[0]];
    const R = leerReporteCompras(XLSX.utils.sheet_to_json(sh, { header: 1, raw: true, defval: "" }));
    const prev = S.cpRep || { m: {} }, m = { ...(prev.m || {}) }, sub = { ...(prev.sub || {}) }, hoy = new Date().toISOString();
    for (const [mes, o] of Object.entries(R.meses)) { m[mes] = JSON.stringify(o); sub[mes] = hoy; }
    await setDoc(doc(db, "red", "compras_rep"), { m, sub });
    S.cpRep = { m, sub };
    msg("cpMsg", `Reporte cargado: ${MES_L(R.desde)}${R.hasta !== R.desde ? " a " + MES_L(R.hasta) : ""} · ${R.filas.toLocaleString("es-PE")} filas · total ${solesR(R.total)}. Esos meses ahora salen del reporte.`);
    pintarCompras();
  } catch (er) { msg("cpMsg", "No se pudo leer el reporte: " + (er?.code ? textoError(er) : er.message), true); }
});
// Recalcula con el kardex ya guardado (sin subir archivo) y publica: abre en segundo plano el módulo Kardex
async function calcularCompras() {
  const b = $("cpCalc"); b.disabled = true; msg("cpMsg", "Calculando las compras con el kardex guardado… puede tardar unos minutos la primera vez. No cierres la página.");
  try {
    if (!$("karFrame").src) $("karFrame").src = "proyeccion.html?solo=kar&v=" + VERSION_PROY;
    let w = null;
    for (let i = 0; i < 240 && !w; i++) { await new Promise(r => setTimeout(r, 500)); const x = $("karFrame").contentWindow; if (x?.recalcularPron && x?.publicarExtras) w = x; }
    if (!w) throw new Error("no terminó de cargar el módulo Kardex");
    const aviso = await w.recalcularPron();
    if (aviso && /no se pudo|error/i.test(aviso)) throw new Error(aviso);
    const r = await w.publicarExtras();
    S.cp = null; await cargarCompras(true);
    if (!S.cp?.m?.length) throw new Error((r?.errores || []).join(" · ") || `no se encontraron compras (productos con compras: ${r?.conCompras ?? "?"})`);
    msg("cpMsg", r.errores.length ? "Compras calculadas. Otros avisos: " + r.errores.join(" · ") : ""); toast(`Compras calculadas (${r.labs} laboratorios)`);
  } catch (e) { msg("cpMsg", "No se pudo calcular: " + (e.message || e), true); }
  finally { b.disabled = false; }
}
$("cpCalc").addEventListener("click", calcularCompras);
// Evaluación: genera el detalle por sucursal (red/ev_…) con el kardex ya guardado, sin pasar por Atención a sucursales
$("evGen").addEventListener("click", async () => {
  const b = $("evGen"); b.disabled = true; msg("evMsg", "Generando el detalle de cada sucursal con el kardex guardado… puede tardar un par de minutos. No cierre la página.");
  try {
    if (!$("karFrame").src) $("karFrame").src = "proyeccion.html?solo=kar&v=" + VERSION_PROY;
    let w = null;
    for (let i = 0; i < 240 && !w; i++) { await new Promise(r => setTimeout(r, 500)); const x = $("karFrame").contentWindow; if (x?.publicarExtras) w = x; }
    if (!w) throw new Error("no terminó de cargar el módulo Kardex");
    const r = await w.publicarExtras(), ev = (r?.hechos || []).filter(h => h.startsWith("ev_")).length;
    await cargarEval(true);
    if (!ev) throw new Error((r?.errores || []).join(" · ") || "no se generó el detalle de ninguna sucursal");
    msg("evMsg", r.errores.length ? `Detalle generado (${ev} sucursales). Avisos: ` + r.errores.join(" · ") : ""); toast(`Detalle generado: ${ev} sucursales`);
  } catch (e) { msg("evMsg", "No se pudo generar el detalle: " + (e.message || e), true); }
  finally { b.disabled = false; }
});
// Revisar meses: qué meses del kardex están guardados (proy_config/meses) y cuánto se compró en cada uno
$("cpDiag").addEventListener("click", async () => {
  const box = $("cpDiagBox"); box.hidden = !box.hidden; if (box.hidden) return;
  box.innerHTML = '<p class="muted">Revisando…</p>';
  try {
    const d = await getDoc(doc(db, "proy_config", "meses")), m = d.exists() ? d.data().m || {} : {};
    const C = S.cp || { m: [], lab: {} }, tot = C.m.map((_, i) => Object.values(C.lab || {}).reduce((a, t) => a + Math.max(0, +String(t).split(",")[i] || 0), 0));
    const meses = [...new Set([...Object.keys(m), ...C.m])].sort();
    box.innerHTML = `<p class="muted">Cada mes debe tener kardex guardado <b>con todos los almacenes, incluida Droguería FS</b> (ahí se registran las compras). Un mes sin compras normalmente es un mes que no se subió o que se subió solo con las sucursales.</p>
      <div class="tabla-wrap"><table class="tabla"><thead><tr><th>Mes</th><th class="der">Movimientos del kardex guardados</th><th class="der">Compras (S/)</th><th>Última carga</th></tr></thead><tbody>` +
      meses.map(x => { const i = C.m.indexOf(x), t = i >= 0 ? tot[i] : null, me = m[x];
        return `<tr${!t ? ' class="revisar"' : ""}><td><b>${MES_L(x)}</b></td><td class="der">${me ? nf(me.movimientos || 0) : '<span class="mal">no hay kardex de este mes</span>'}</td><td class="der">${t ? solesR(t) : '<span class="mal">sin compras</span>'}</td><td>${me?.actualizado ? fFecha(me.actualizado) : "–"}</td></tr>`; }).join("") + "</tbody></table></div>";
  } catch (e) { box.innerHTML = `<p class="mal">${esc(textoError(e))}</p>`; }
});
$("cpXls").addEventListener("click", () => {
  const D = datosCompras(); if (!D.labs.length) return toast("No hay compras para descargar.");
  const fila = (l, v, t) => ({ Laboratorio: l, ...Object.fromEntries(D.meses.flatMap((m, j) => [[MES_L(m) + " %", D.totMes[j] ? Math.round(Math.max(0, v[j]) / D.totMes[j] * 10000) / 100 : 0], [MES_L(m) + " S/", Math.round(v[j])]])), "Periodo %": D.tot ? Math.round(t / D.tot * 10000) / 100 : 0, "Periodo S/": Math.round(t) });
  excelDe([...D.labs.map(a => fila(a.l, a.v, a.tot)), fila("COMPRAS (total)", D.totMes, D.tot)], "Compras", `compras_por_laboratorio_${S.cpDesde}_${S.cpHasta}`);
});

/* ===================== productos que buscan los clientes ===================== */
// productos_nuevos/{id} = { prod, tipo: receta|consulta, cant, nota, suc, porUid, porNombre, creado, foto: true|false,
//   tambien: [{ suc, porNombre, f }] (otras sucursales a las que también se lo pidieron), estado, notaAdmin }
// productos_nuevos_foto/{id} = { d: "data:image/jpeg;base64,…", porUid }  (la foto aparte, para que la lista cargue rápido)
const NUE_EST = { nuevo: ["🆕 Nuevo", "amb"], evaluando: ["🔎 En evaluación", "azul"], se_compra: ["🛒 Se va a comprar", "verde"], disponible: ["✅ Ya disponible", "verde"], no_trabaja: ["⛔ No se trabajará", "rojo"] };
const NUE_TIPO = { receta: "📄 Receta", consulta: "🗣 Consulta del paciente" };
S.nueFotos = new Map(); S.nueMostrar = 30;
function escucharNue() {
  if (S.nueSub) return;
  S.nueSub = true;
  S.nueIni = false;
  S.subs.push(onSnapshot(collection(db, "productos_nuevos"), sn => {
    S.nue = sn.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (b.creado?.toMillis?.() || Date.now()) - (a.creado?.toMillis?.() || Date.now()));
    // aviso de lo que registran otros (no en la primera carga ni lo propio)
    if (S.nueIni) for (const c of sn.docChanges()) if (c.type === "added" && !c.doc.metadata.hasPendingWrites && c.doc.data().porUid !== S.perfil?.uid) alertarNue({ id: c.doc.id, ...c.doc.data() });
    S.nueIni = true;
    if (S.vista === "vNue") marcarNueVisto();
    S.nueErr = ""; pintarNav(); if (S.vista === "vNue") pintarNue();
  }, e => { S.nueErr = textoError(e); S.nueSub = false; if (S.vista === "vNue") pintarNue(); }));
}
const fNue = t => { const d = t?.toDate ? t.toDate() : null; return d ? d.toLocaleDateString("es-PE", { day: "2-digit", month: "2-digit", year: "2-digit" }) + " " + d.toLocaleTimeString("es-PE", { hour: "2-digit", minute: "2-digit" }) : "ahora"; };
const sucsNue = d => [d.suc, ...(d.tambien || []).map(t => t.suc)].filter(Boolean);
function filtrosNue() {
  const q = norm($("nueQ").value).trim().split(/\s+/).filter(Boolean), suc = $("nueSuc").value, est = $("nueEst").value;
  return (S.nue || []).filter(d => (!suc || sucsNue(d).includes(suc)) && (!est || (d.estado || "nuevo") === est)
    && (!q.length || q.every(w => norm([d.prod, d.nota, d.porNombre, corto(d.suc)].join(" ")).includes(w))));
}
function pintarNue() {
  msg("nueMsg", S.nueErr || "", true);
  const admin = esAdmin(), todos = S.nue || [];
  $("nueLink").hidden = !admin;
  if (!$("nueSuc").options.length || $("nueSuc").dataset.n !== String(FARMACIAS.length)) {
    $("nueSuc").innerHTML = '<option value="">Todas las sucursales</option>' + FARMACIAS.filter(f => /^ALMACEN /.test(f)).map(f => `<option value="${esc(f)}">${esc(corto(f))}</option>`).join("");
    $("nueSuc").dataset.n = String(FARMACIAS.length);
    $("nueEst").innerHTML = '<option value="">Todos los estados</option>' + Object.entries(NUE_EST).map(([k, [t]]) => `<option value="${k}">${t}</option>`).join("");
  }
  // lo más buscado: el mismo nombre (sin mayúsculas ni tildes) en varias sucursales o varias veces
  const g = new Map(); for (const d of todos) { const k = norm(d.prod).replace(/\s+/g, " ").trim(); const x = g.get(k) || { n: d.prod, veces: 0, s: new Set() }; x.veces += 1 + (d.tambien || []).length; sucsNue(d).forEach(f => x.s.add(f)); g.set(k, x); }
  const top = [...g.values()].sort((a, b) => b.s.size - a.s.size || b.veces - a.veces).slice(0, 5);
  const mes = new Date().toISOString().slice(0, 7), deMes = todos.filter(d => (d.creado?.toDate?.() || new Date()).toISOString().slice(0, 7) === mes);
  $("nueRes").innerHTML = `<div class="card pd-kpi"><small>Registrados este mes</small><b class="n">${nf(deMes.length)}</b><small>en total: ${nf(todos.length)}</small></div>
    <div class="card pd-kpi nue-top"><small>Lo más buscado</small>${top.length ? `<ol>${top.map(x => `<li><b>${esc(x.n)}</b> <small class="muted">· ${x.s.size} ${x.s.size === 1 ? "sucursal" : "sucursales"} · ${x.veces} ${x.veces === 1 ? "vez" : "veces"}</small></li>`).join("")}</ol>` : '<small class="muted">Aún no hay registros.</small>'}</div>`;
  const lista = filtrosNue(), miS = miFarm();
  $("nueLista").innerHTML = lista.length ? lista.slice(0, S.nueMostrar).map(d => {
    const e = NUE_EST[d.estado || "nuevo"] || NUE_EST.nuevo, ya = (miS && sucsNue(d).includes(miS)), otros = (d.tambien || []);
    return `<article class="card nue-item">
      <div class="nue-foto" data-nuefoto="${esc(d.id)}">${d.foto ? (S.nueFotos.get(d.id) ? `<img src="${S.nueFotos.get(d.id)}" alt="Foto">` : '<span class="muted">📷 cargando…</span>') : '<span class="nue-sin">Sin foto</span>'}</div>
      <div class="nue-cuerpo">
        <h3>${esc(d.prod)}</h3>
        <p class="muted">${NUE_TIPO[d.tipo] || ""}${d.cant ? ` · pedían ${nf(d.cant)}` : ""}</p>
        ${d.nota ? `<p>${esc(d.nota)}</p>` : ""}
        <p class="nue-quien"><b>${esc(d.suc ? corto(d.suc) : "Abastecimiento")}</b> · ${esc(d.porNombre || "")} · ${fNue(d.creado)}</p>
        ${otros.length ? `<p class="nue-tamb">🙋 También lo pidieron en: ${otros.map(t => `<b>${esc(corto(t.suc))}</b>`).join(", ")}</p>` : ""}
        <div class="nue-acc">
          ${admin ? `<select class="ev-sel" data-nueest="${esc(d.id)}">${Object.entries(NUE_EST).map(([k, [t]]) => `<option value="${k}" ${k === (d.estado || "nuevo") ? "selected" : ""}>${t}</option>`).join("")}</select>
            <input class="nue-na" data-nuenota="${esc(d.id)}" value="${esc(d.notaAdmin || "")}" placeholder="Nota de Abastecimiento (opcional)" maxlength="200">`
          : `<span class="chip ${e[1]}">${e[0]}</span>${d.notaAdmin ? ` <small>${esc(d.notaAdmin)}</small>` : ""}`}
          ${miS && !ya ? `<button class="btn sm" type="button" data-nuetamb="${esc(d.id)}">🙋 A mi sucursal también se lo pidieron</button>` : ""}
          <button class="btn sm nue-wa" type="button" data-nuewa="${esc(d.id)}" title="Enviar a un grupo de WhatsApp">📲 WhatsApp</button>
          ${admin || d.porUid === S.perfil?.uid ? `<button class="btn sm peligro" type="button" data-nueborrar="${esc(d.id)}" title="Borrar este registro">🗑</button>` : ""}
        </div>
      </div></article>`; }).join("") : `<p class="muted nue-vacio">${todos.length ? "Ningún registro con esos filtros." : "Todavía no se registró ningún producto. Use «📷 Registrar producto» cuando un cliente busque algo que no tenemos."}</p>`;
  $("nueMas").innerHTML = lista.length > S.nueMostrar ? `<button class="btn" type="button" id="nueMasBtn">Ver más (de ${lista.length})</button>` : "";
  cargarFotosNue(lista.slice(0, S.nueMostrar));
}
async function cargarFotosNue(lista) {
  const falta = lista.filter(d => d.foto && !S.nueFotos.has(d.id)); if (!falta.length) return;
  await Promise.all(falta.map(async d => { try { const x = await getDoc(doc(db, "productos_nuevos_foto", d.id)); S.nueFotos.set(d.id, x.exists() ? x.data().d : ""); } catch { S.nueFotos.set(d.id, ""); } }));
  if (S.vista === "vNue") for (const d of falta) { const el = document.querySelector(`[data-nuefoto="${CSS.escape(d.id)}"]`); if (el) el.innerHTML = S.nueFotos.get(d.id) ? `<img src="${S.nueFotos.get(d.id)}" alt="Foto">` : '<span class="nue-sin">Sin foto</span>'; }
}
// foto: se achica en el teléfono (máx. 1100 px, JPEG) para que pese poco
function achicarFoto(file) {
  return new Promise((ok, mal) => {
    const img = new Image(), url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      let w = img.naturalWidth, h = img.naturalHeight; const k = Math.min(1, 1100 / Math.max(w, h)); w = Math.round(w * k); h = Math.round(h * k);
      const c = document.createElement("canvas"); c.width = w; c.height = h; c.getContext("2d").drawImage(img, 0, 0, w, h);
      let q = 0.72, d = c.toDataURL("image/jpeg", q); while (d.length > 600000 && q > 0.3) { q -= 0.12; d = c.toDataURL("image/jpeg", q); }
      ok(d);
    };
    img.onerror = () => { URL.revokeObjectURL(url); mal(new Error("no se pudo leer la foto")); };
    img.src = url;
  });
}
function abrirNue() {
  S.nueFoto = ""; S.nueTipo = "receta";
  $("nueFotoPrev").innerHTML = ""; $("nueProd").value = ""; $("nueCant").value = "1"; $("nueNota").value = ""; $("nueCat").innerHTML = ""; msg("nueDMsg", "");
  document.querySelectorAll("[data-nuetipo]").forEach(b => b.setAttribute("aria-pressed", b.dataset.nuetipo === S.nueTipo));
  $("nueSucD").textContent = miFarm() ? corto(miFarm()) : "Abastecimiento (sin sucursal)";
  $("nueDlg").showModal();
}
$("nueNuevo").addEventListener("click", abrirNue);
$("nueFotoF").addEventListener("change", async e => {
  const f = e.target.files[0]; e.target.value = ""; if (!f) return;
  try { S.nueFoto = await achicarFoto(f); $("nueFotoPrev").innerHTML = `<img src="${S.nueFoto}" alt="Foto"><button type="button" class="btn sm" id="nueFotoQuitar">Quitar foto</button>`; }
  catch (x) { msg("nueDMsg", x.message, true); }
});
// si lo que escriben ya está en el catálogo, se avisa (puede que sí lo trabajemos)
$("nueProd").addEventListener("input", () => {
  const t = $("nueProd").value.trim(), r = t.length >= 4 ? buscarCat(t).slice(0, 4) : [];
  $("nueCat").innerHTML = r.length ? `<small class="muted">¿Es alguno de estos? Ya están en nuestro catálogo:</small> ${r.map(p => `<span class="chip">${esc(p.n)} <code>${esc(p.c)}</code></span>`).join(" ")}` : "";
});
$("nueDlg").addEventListener("click", async e => {
  if (e.target.closest("[data-cerrar-dlg]") || e.target === $("nueDlg")) return $("nueDlg").close();
  const t = e.target.closest("[data-nuetipo]"); if (t) { S.nueTipo = t.dataset.nuetipo; document.querySelectorAll("[data-nuetipo]").forEach(b => b.setAttribute("aria-pressed", b === t)); return; }
  if (e.target.closest("#nueFotoQuitar")) { S.nueFoto = ""; $("nueFotoPrev").innerHTML = ""; return; }
  if (!e.target.closest("#nueGuardar")) return;
  const prod = $("nueProd").value.trim().replace(/\s+/g, " ");
  if (prod.length < 2 && !S.nueFoto) return msg("nueDMsg", "Escriba qué producto buscan o tome una foto de la receta.", true);
  const b = $("nueGuardar"); b.disabled = true; msg("nueDMsg", "Guardando…");
  try {
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    if (S.nueFoto) await setDoc(doc(db, "productos_nuevos_foto", id), { d: S.nueFoto, porUid: S.perfil.uid });
    const reg = { prod: (prod || "(ver foto)").slice(0, 150), tipo: S.nueTipo, cant: Math.max(0, Math.round(+$("nueCant").value || 0)),
      nota: $("nueNota").value.trim().slice(0, 300), suc: miFarm() || "", porUid: S.perfil.uid, porNombre: S.perfil.nombre || S.perfil.usuario || "",
      creado: serverTimestamp(), foto: !!S.nueFoto, tambien: [], estado: "nuevo" };
    await setDoc(doc(db, "productos_nuevos", id), reg);
    if (S.nueFoto) S.nueFotos.set(id, S.nueFoto);
    // listo: se ofrece mandarlo al grupo de WhatsApp (el envío lo confirma la persona en WhatsApp)
    S.nueWa = { id, ...reg }; $("nueDlg").close(); $("nueOkDlg").showModal();
  } catch (x) { msg("nueDMsg", textoError(x), true); }
  finally { b.disabled = false; }
});
$("nueLista").addEventListener("click", async e => {
  const tb = e.target.closest("[data-nuetamb]");
  if (tb) { const d = (S.nue || []).find(x => x.id === tb.dataset.nuetamb); if (!d) return;
    try { await updateDoc(doc(db, "productos_nuevos", d.id), { tambien: [...(d.tambien || []), { suc: miFarm(), porNombre: S.perfil.nombre || S.perfil.usuario || "", f: new Date().toISOString() }] }); toast("Anotado: a su sucursal también se lo pidieron"); }
    catch (x) { toast(textoError(x)); } return; }
  const br = e.target.closest("[data-nueborrar]");
  if (br) { if (!confirm("¿Borrar este registro?")) return; const id = br.dataset.nueborrar;
    try { await deleteDoc(doc(db, "productos_nuevos", id)); deleteDoc(doc(db, "productos_nuevos_foto", id)).catch(() => {}); toast("Registro borrado"); } catch (x) { toast(textoError(x)); } return; }
  const im = e.target.closest(".nue-foto img"); if (im) window.open().document.write(`<title>Foto</title><img src="${im.src}" style="max-width:100%">`);
});
$("nueLista").addEventListener("change", async e => {
  const s = e.target.closest("[data-nueest]"), n = e.target.closest("[data-nuenota]"); if (!s && !n) return;
  try { await updateDoc(doc(db, "productos_nuevos", (s || n).dataset[s ? "nueest" : "nuenota"]), s ? { estado: s.value } : { notaAdmin: n.value.trim().slice(0, 200) }); toast("Guardado"); }
  catch (x) { toast(textoError(x)); }
});
["nueQ", "nueSuc", "nueEst"].forEach(id => $(id).addEventListener("input", () => { S.nueMostrar = 30; pintarNue(); }));
$("nueMas").addEventListener("click", e => { if (e.target.closest("#nueMasBtn")) { S.nueMostrar += 30; pintarNue(); } });
$("nueXls").addEventListener("click", () => {
  const l = filtrosNue(); if (!l.length) return toast("No hay registros para descargar.");
  excelDe(l.map(d => ({ Fecha: fNue(d.creado), Sucursal: d.suc ? corto(d.suc) : "Abastecimiento", Producto: d.prod, Tipo: (NUE_TIPO[d.tipo] || "").replace(/^\S+ /, ""), Cantidad: d.cant || "",
    Nota: d.nota || "", "Registró": d.porNombre || "", "También en": (d.tambien || []).map(t => corto(t.suc)).join(", "), Estado: (NUE_EST[d.estado || "nuevo"] || NUE_EST.nuevo)[0].replace(/^\S+ /, ""), "Nota de Abastecimiento": d.notaAdmin || "", Foto: d.foto ? "sí" : "no" })),
    "Productos buscados", "productos_que_buscan_" + hoyISO());
});

/* ===================== flujograma de abastecimiento ===================== */
// Símbolos estándar: ini/fin (óvalo), proc (rectángulo), sub (proceso predefinido: abre su flujograma), doc (documento),
// io (entrada/salida de datos), dec (decisión: «si» sigue hacia abajo; «no» va al costado y puede volver a un paso).
const FLUJO = [
  { t: "Compras", pasos: [
    { k: "ini", t: "Inicio" },
    { k: "proc", t: "A. Filtro de movimientos de productos en un periodo" },
    { k: "doc", t: "B. Envío de solicitud de cotización", id: "cot" },
    { k: "doc", t: "C. Recepción de propuesta de compra" },
    { k: "proc", t: "D. Evaluación: vencimiento, lotes, fechas, precio" },
    { k: "dec", t: "E. ¿Se confirma?", vuelve: "cot" },
    { k: "proc", t: "Espera de llegada de mercadería (x días)" },
    { k: "fin", t: "Pasa a 2. Recepción y revisión" }] },
  { t: "Recepción y revisión", sub: "Toda operación en droguería", pasos: [
    { k: "ini", t: "Inicio" },
    { k: "proc", t: "A. Recepción de mercadería" },
    { k: "io", t: "B. Registro de llegada" },
    { k: "proc", t: "C. Espera" },
    { k: "proc", t: "D. Revisión de mercadería" },
    { k: "dec", t: "E. ¿Conforme?", no: { k: "proc", t: "Se registra la observación" } },
    { k: "doc", t: "F. Envío de factura a administración" },
    { k: "fin", t: "Pasa a 3. Ingreso y almacenamiento" }] },
  { t: "Ingreso y almacenamiento", sub: "Administración y droguería", pasos: [
    { k: "ini", t: "Inicio" },
    { k: "proc", t: "G. Revisión con la orden de compra (comparación)" },
    { k: "doc", t: "H. Ingreso de la orden de compra" },
    { k: "proc", t: "I. Envío a gerencia: revisión de política, vencimiento y lotes" },
    { k: "proc", t: "J. Finalizar observación" },
    { k: "proc", t: "Separación de productos" },
    { k: "proc", t: "Ingreso de mercadería a almacén (almacenaje)" },
    { k: "fin", t: "Pasa a 4. Distribución" }] },
  { t: "Distribución", vars: [
    { t: "Actual", pasos: [
      { k: "ini", t: "Inicio" },
      { k: "doc", t: "Requerimiento de sucursales" },
      { k: "proc", t: "Revisión en droguería" },
      { k: "proc", t: "Filtrado" },
      { k: "proc", t: "Preparación" },
      { k: "proc", t: "Envío" },
      { k: "fin", t: "Entrega" }] },
    { t: "Futuro", pasos: [
      { k: "ini", t: "Inicio" },
      { k: "proc", t: "Evaluación de desabastecimiento", r: "Carlos" },
      { k: "doc", t: "Lista de atención", r: "Carlos" },
      { k: "io", t: "Ingreso a sistema", r: "Carlos" },
      { k: "proc", t: "Preparación", r: "Droguería" },
      { k: "proc", t: "Envío y entrega" },
      { k: "proc", t: "Evaluación de productos faltantes" },
      { k: "proc", t: "Seguimiento de productos pendientes" },
      { k: "doc", t: "Envío de faltantes a compras o gerencia" },
      { k: "dec", t: "¿Compras da respuesta?", no: { k: "proc", t: "Se espera" } },
      { k: "proc", t: "Se abastece" },
      { k: "fin", t: "Fin" }] }] }];
const FL_COL = { ini: ["#FFF3B0", "#B89400"], fin: ["#FFF3B0", "#B89400"], proc: ["#ECE6F7", "#7A64A8"], sub: ["#ECE6F7", "#5B2D6E"], doc: ["#DCEBFF", "#2F6FD0"], io: ["#FFE6CC", "#D9730D"], dec: ["#FFE3D3", "#D9602A"] };
const flLineas = (t, n) => { const out = []; let l = ""; for (const w of String(t).split(" ")) { if ((l + " " + w).trim().length > n && l) { out.push(l); l = w; } else l = (l + " " + w).trim(); } if (l) out.push(l); return out; };
// una figura centrada en (x, y) de ancho w y alto h, con su texto (y el responsable debajo, más chico)
function flFig(k, x, y, w, h, t, r, extra = "") {
  const [f, c] = FL_COL[k], x0 = x - w / 2, y0 = y - h / 2; let sh;
  if (k === "ini" || k === "fin") sh = `<rect x="${x0}" y="${y0}" width="${w}" height="${h}" rx="${h / 2}" fill="${f}" stroke="${c}" stroke-width="2"/>`;
  else if (k === "dec") sh = `<polygon points="${x},${y0} ${x0 + w},${y} ${x},${y0 + h} ${x0},${y}" fill="${f}" stroke="${c}" stroke-width="2"/>`;
  else if (k === "io") sh = `<polygon points="${x0 + 18},${y0} ${x0 + w},${y0} ${x0 + w - 18},${y0 + h} ${x0},${y0 + h}" fill="${f}" stroke="${c}" stroke-width="2"/>`;
  else if (k === "doc") sh = `<path d="M${x0},${y0} H${x0 + w} V${y0 + h - 8} C${x0 + w * .75},${y0 + h - 22} ${x0 + w * .25},${y0 + h + 8} ${x0},${y0 + h - 8} Z" fill="${f}" stroke="${c}" stroke-width="2"/>`;
  else sh = `<rect x="${x0}" y="${y0}" width="${w}" height="${h}" rx="4" fill="${f}" stroke="${c}" stroke-width="2"/>` + (k === "sub" ? `<line x1="${x0 + 12}" y1="${y0}" x2="${x0 + 12}" y2="${y0 + h}" stroke="${c}" stroke-width="2"/><line x1="${x0 + w - 12}" y1="${y0}" x2="${x0 + w - 12}" y2="${y0 + h}" stroke="${c}" stroke-width="2"/>` : "");
  const ls = flLineas(t, k === "dec" ? 16 : k === "sub" ? 18 : 26), lh = 16, tot = ls.length * lh + (r ? 14 : 0), ty = y - tot / 2 + 12 - (k === "doc" ? 4 : 0);
  return `<g${extra}>${sh}${ls.map((l, i) => `<text x="${x}" y="${ty + i * lh}" text-anchor="middle" class="fl-t">${esc(l)}</text>`).join("")}${r ? `<text x="${x}" y="${ty + ls.length * lh}" text-anchor="middle" class="fl-r">👤 ${esc(r)}</text>` : ""}</g>`;
}
const flFlecha = pts => `<polyline points="${pts.map(p => p.join(",")).join(" ")}" fill="none" stroke="#475467" stroke-width="1.8" marker-end="url(#flPunta)"/>`;
const FL_DEFS = '<defs><marker id="flPunta" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#475467"/></marker></defs>';
const flAlto = p => p.k === "dec" ? 110 : p.k === "ini" || p.k === "fin" ? 48 : Math.max(58, flLineas(p.t, 26).length * 16 + (p.r ? 14 : 0) + 22);
// flujograma general: Inicio → 4 procesos (clic para abrir) → Fin; horizontal en pantalla ancha, vertical en el celular
function flGeneral() {
  const ancho = $("flMapa").clientWidth || 1000, hor = ancho > 760, nodos = [{ k: "ini", t: "Inicio" }, ...FLUJO.map((f, i) => ({ k: "sub", t: `${i + 1}. ${f.t}${f.sub ? ` (${f.sub})` : ""}`, i })), { k: "fin", t: "Fin" }];
  let g = "", W, H;
  if (hor) {
    const ws = nodos.map(n => n.k === "sub" ? 170 : 96), gap = 46; W = ws.reduce((a, b) => a + b, 0) + gap * (nodos.length - 1) + 20; H = 130; let x = 10;
    nodos.forEach((n, j) => { const cx = x + ws[j] / 2; g += flFig(n.k, cx, 65, ws[j], n.k === "sub" ? 96 : 50, n.t, "", n.k === "sub" ? ` class="fl-clic${S.flSel === n.i ? " sel" : ""}" data-flp="${n.i}"` : "");
      if (j < nodos.length - 1) g += flFlecha([[x + ws[j] + 2, 65], [x + ws[j] + gap - 2, 65]]); x += ws[j] + gap; });
  } else {
    W = 320; let y = 10; H = 0; const hs = nodos.map(n => n.k === "sub" ? 80 : 46), gap = 30;
    nodos.forEach((n, j) => { const cy = y + hs[j] / 2; g += flFig(n.k, 160, cy, n.k === "sub" ? 260 : 130, hs[j], n.t, "", n.k === "sub" ? ` class="fl-clic${S.flSel === n.i ? " sel" : ""}" data-flp="${n.i}"` : "");
      if (j < nodos.length - 1) g += flFlecha([[160, y + hs[j] + 2], [160, y + hs[j] + gap - 2]]); y += hs[j] + gap; });
    H = y - gap + 10;
  }
  return `<svg viewBox="0 0 ${W} ${H}" class="fl-svg" style="max-width:${W}px">${FL_DEFS}${g}</svg>`;
}
// flujograma de un proceso: columna principal; el «no» de cada decisión va a la derecha y vuelve al paso indicado
function flDetalle(f) {
  const cx = 170, sx = 430, wP = 250, wS = 190, gap = 34; let y = 12, g = ""; const pos = {}, vueltas = [];
  f.pasos.forEach((p, j) => {
    const h = flAlto(p), cy = y + h / 2, w = p.k === "dec" ? 220 : p.k === "ini" || p.k === "fin" ? 200 : wP;
    g += flFig(p.k, cx, cy, w, h, p.t, p.r); if (p.id) pos[p.id] = { cy, w };
    if (p.k === "dec" && p.no) {
      const hn = flAlto(p.no); g += flFig(p.no.k, sx, cy, wS, hn, p.no.t, p.no.r);
      g += flFlecha([[cx + w / 2, cy], [sx - wS / 2 - 2, cy]]) + `<text x="${cx + w / 2 + 10}" y="${cy - 6}" class="fl-no">No</text>`;
      if (p.vuelve) vueltas.push({ desde: cy - hn / 2, a: p.vuelve });
    } else if (p.k === "dec" && p.vuelve) {
      g += `<polyline points="${cx + w / 2},${cy} ${sx},${cy}" fill="none" stroke="#475467" stroke-width="1.8"/><text x="${cx + w / 2 + 10}" y="${cy - 6}" class="fl-no">No</text>`;
      vueltas.push({ desde: cy + 2, a: p.vuelve });
    }
    if (j < f.pasos.length - 1) { g += flFlecha([[cx, y + h + 2], [cx, y + h + gap - 2]]); if (p.k === "dec") g += `<text x="${cx + 8}" y="${y + h + 20}" class="fl-si">Sí</text>`; }
    y += h + gap;
  });
  for (const v of vueltas) { const d = pos[v.a]; if (d) g += flFlecha([[sx, v.desde - 2], [sx, d.cy], [cx + d.w / 2 + 2, d.cy]]); }
  return `<svg viewBox="0 0 560 ${y - gap + 14}" class="fl-svg" style="max-width:560px">${FL_DEFS}${g}</svg>`;
}
const FL_LEY = [["ini", "Inicio / fin"], ["sub", "Proceso (clic para abrir)"], ["proc", "Actividad"], ["doc", "Documento"], ["dec", "Decisión"], ["io", "Registro de datos"]];
S.flSel = -1;
function pintarFlujo() {
  $("flMapa").innerHTML = `<h3 class="fl-h">Flujograma general</h3>${flGeneral()}`;
  $("flLey").innerHTML = FL_LEY.map(([k, t]) => `<span><svg viewBox="0 0 60 34" width="46" height="26">${flFig(k, 30, 17, k === "dec" ? 44 : 54, k === "dec" ? 32 : 26, "", "")}</svg>${t}</span>`).join("");
  $("flDet").innerHTML = S.flSel < 0 ? '<p class="muted fl-ayuda">👆 Haga clic en uno de los 4 procesos para abrir su flujograma con sus subprocesos.</p>'
    : (f => `<section class="card fl-col"><div class="fl-cab"><h3>${S.flSel + 1}. ${esc(f.t)}${f.sub ? ` <small class="muted">(${esc(f.sub)})</small>` : ""}</h3><button class="btn sm fl-no-imp" type="button" id="flCerrar">← Volver al general</button></div>
      ${f.vars ? `<div class="fl-vars">${f.vars.map(v => `<div><h4 class="fl-var">${esc(v.t)}</h4>${flDetalle(v)}</div>`).join("")}</div>` : flDetalle(f)}</section>`)(FLUJO[S.flSel]);
}
$("flMapa").addEventListener("click", e => { const b = e.target.closest("[data-flp]"); if (!b) return; S.flSel = S.flSel === +b.dataset.flp ? -1 : +b.dataset.flp; pintarFlujo(); if (S.flSel >= 0) $("flDet").scrollIntoView({ behavior: "smooth", block: "start" }); });
$("flDet").addEventListener("click", e => { if (e.target.closest("#flCerrar")) { S.flSel = -1; pintarFlujo(); } });
addEventListener("resize", () => { if (S.vista === "vFlujo") pintarFlujo(); });
$("flImp").addEventListener("click", () => print());
$("flPant").addEventListener("click", () => { const el = $("vFlujo"); (document.fullscreenElement ? document.exitFullscreen() : el.requestFullscreen?.())?.catch?.(() => {}); });

/* filtros tipo Excel en las tablas: fx.js (compartido con los módulos del kardex) */
const fxAplicar = (...a) => window.fxAplicar(...a);
/* ===================== lo que ve cada sucursal en «Lo que me van a atender» ===================== */
// aten_vis/{SUCURSAL} = { tipos: ["A","B",…] (sin el campo: todos), ocultos: [códigos], mostrar: [códigos que se ven aunque su tipo no] }
const AT_TIPOS = ["A", "B", "C", "D", "E"];
function visAten(i) {
  const V = S.atVis; if (!V) return true;
  if ((V.mostrar || []).includes(i.c)) return true;
  if ((V.ocultos || []).includes(i.c)) return false;
  return !V.tipos || V.tipos.includes(i.cat || "E");
}
function pintarVisAten(todos) {
  const box = $("atVisBox"), admin = esAdmin(); box.hidden = !admin || !todos.length; if (box.hidden) return;
  const V = S.atVis || {}, tipos = V.tipos || AT_TIPOS, n = todos.filter(visAten).length, porT = t => todos.filter(i => (i.cat || "E") === t).length;
  box.innerHTML = `<b>Lo que ve la sucursal:</b>
    <span class="at-vis-tipos">${AT_TIPOS.map(t => `<label class="check"><input type="checkbox" data-attipo="${t}" ${tipos.includes(t) ? "checked" : ""}> <span class="at-cat ${t}">${t}</span> <small class="muted">${nf(porT(t))}</small></label>`).join("")}</span>
    <span class="muted">· ve <b>${nf(n)}</b> de ${nf(todos.length)} productos${(V.ocultos || []).length ? ` · ${nf(V.ocultos.length)} ocultos uno por uno` : ""}${(V.mostrar || []).length ? ` · ${nf(V.mostrar.length)} mostrados aparte` : ""}</span>
    ${S.atVis ? '<button type="button" class="btn sm" id="atVisReset">Mostrar todo</button>' : ""}
    <small class="muted at-vis-ayuda">Marque los tipos que verá la sucursal. Con el botón de la última columna puede ocultar o mostrar productos uno por uno.</small>`;
}
async function guardarVisAten(cambio) {
  const suc = S.atSuc || FARMACIAS[0], V = S.atVis || {};
  const nuevo = { tipos: V.tipos || AT_TIPOS, ocultos: V.ocultos || [], mostrar: V.mostrar || [], ...cambio };
  try { await setDoc(doc(db, "aten_vis", suc), { ...nuevo, porNombre: S.perfil.nombre || S.perfil.usuario || "", actualizado: serverTimestamp() }); S.atVis = nuevo; pintarAten(); }
  catch (e) { toast(textoError(e)); }
}
$("atVisBox").addEventListener("change", e => {
  const t = e.target.closest("[data-attipo]"); if (!t) return;
  const tipos = [...$("atVisBox").querySelectorAll("[data-attipo]")].filter(x => x.checked).map(x => x.dataset.attipo);
  // al cambiar los tipos, los productos sueltos de esos tipos vuelven a seguir la regla general
  const V = S.atVis || {}, cat = new Map((S.aten?.items || []).map(i => [i.c, i.cat || "E"]));
  guardarVisAten({ tipos, ocultos: (V.ocultos || []).filter(c => cat.get(c) !== t.dataset.attipo), mostrar: (V.mostrar || []).filter(c => cat.get(c) !== t.dataset.attipo) });
});
$("atVisBox").addEventListener("click", async e => {
  if (!e.target.closest("#atVisReset")) return;
  if (!confirm("¿Volver a mostrar todo a la sucursal?")) return;
  try { await deleteDoc(doc(db, "aten_vis", S.atSuc || FARMACIAS[0])); S.atVis = null; pintarAten(); } catch (x) { toast(textoError(x)); }
});
$("atTabla").addEventListener("click", e => {
  const b = e.target.closest("[data-atvis]"); if (!b) return;
  const i = (S.aten?.items || []).find(x => x.c === b.dataset.atvis); if (!i) return;
  const V = S.atVis || {}, tipos = V.tipos || AT_TIPOS, porTipo = tipos.includes(i.cat || "E");
  let ocultos = (V.ocultos || []).filter(c => c !== i.c), mostrar = (V.mostrar || []).filter(c => c !== i.c);
  if (visAten(i)) { if (porTipo) ocultos.push(i.c); }   // ocultar: si su tipo es visible, se oculta aparte
  else if (!porTipo) mostrar.push(i.c);                 // mostrar: si su tipo está oculto, se muestra aparte
  guardarVisAten({ ocultos, mostrar });
});

/* ===================== busca en la red (catálogos de otras farmacias) ===================== */
// data/competencia/<tienda>.json = { fecha, p: { id: [nombre, marca, presentación, unidades, precio, oferta, tarjeta, url] } }
// (los descarga cada noche scripts/precios_competencia.py). El nombre de cada tienda se muestra disfrazado.
const RED_TIENDAS = [["mifarma", "mi.far.ma"], ["inkafarma", "in.ka.far.ma"], ["boticasperu", "bo.ti.cas.pe.ru"], ["farmaciaslider", "far.ma.cias.li.der"],
  ["universal", "u.ni.ver.sal"], ["boticasysalud", "bo.ti.ca.sa.lud"]];
async function cargarRedComp() {
  if (S.red2) return S.red2; if (S.red2P) return S.red2P;
  S.red2P = Promise.all(RED_TIENDAS.map(async ([a, alias]) => {
    try { const r = await fetch(`data/competencia/${a}.json?d=${hoyISO()}`); if (!r.ok) return [];
      const j = await r.json(); return Object.values(j.p || {}).map(x => ({ n: String(x[0] || ""), m: String(x[1] || ""), pr: x[4], of: x[5], t: alias, k: norm(x[0] + " " + (x[1] || "")) }));
    } catch { return []; }
  })).then(l => (S.red2 = l.flat()));
  return S.red2P;
}
let redT = 0;
$("redQ").addEventListener("input", () => { clearTimeout(redT); redT = setTimeout(buscarRed, 250); });
async function buscarRed() {
  const q = norm($("redQ").value).trim(), box = $("redRes");
  if (q.length < 3) { box.innerHTML = q ? '<p class="muted">Escriba al menos 3 letras.</p>' : ""; return; }
  if (!S.red2) box.innerHTML = '<p class="muted">Cargando los catálogos…</p>';
  const todos = await cargarRedComp(), ws = q.split(/\s+/);
  if (norm($("redQ").value).trim() !== q) return;
  const hall = todos.filter(x => ws.every(w => x.k.includes(w)));
  // el mismo producto en varias tiendas: se junta en una fila («Vendido por mi.farma · inka.farma»)
  const g = new Map();
  for (const x of hall) { const k = norm(x.n).replace(/[^A-Z0-9]+/g, " ").trim(); const a = g.get(k) || { n: x.n, m: x.m, t: [] }; if (!a.m && x.m) a.m = x.m; a.t.push(x); g.set(k, a); }
  const lista = [...g.values()].sort((a, b) => (norm(b.n).startsWith(ws[0]) - norm(a.n).startsWith(ws[0])) || b.t.length - a.t.length || a.n.localeCompare(b.n, "es")).slice(0, 60);
  S.redLista = lista;
  box.innerHTML = lista.length ? `<p class="muted">${nf(g.size)} ${g.size === 1 ? "producto" : "productos"}${g.size > 60 ? " · se muestran los primeros 60" : ""}</p>` + lista.map((a, j) => `<div class="red-item"><button type="button" class="btn sm red-add" data-redadd="${j}" title="Registrar este producto como buscado por un cliente">➕ Añadir</button>
      <b>${esc(a.n)}</b>${a.m ? `<small>LAB. ${esc(a.m.toUpperCase())}</small>` : ""}
      <span class="red-por">Vendido por ${[...new Map(a.t.map(x => [x.t, x])).values()].map(x => `<em>${esc(x.t)}</em>`).join(", ")}</span></div>`).join("")
    : '<p class="muted">Ninguna farmacia de la red lo tiene en su catálogo.</p>';
}
// «Añadir» en un resultado de la red: abre el registro con el nombre (y el laboratorio en la nota) ya puestos
$("redRes").addEventListener("click", e => {
  const b = e.target.closest("[data-redadd]"); if (!b) return; const a = S.redLista?.[+b.dataset.redadd]; if (!a) return;
  abrirNue(); $("nueProd").value = a.n.slice(0, 150); if (a.m) $("nueNota").value = ("Lab. " + a.m).slice(0, 300);
  $("nueProd").dispatchEvent(new Event("input"));
});

// WhatsApp: no se puede publicar solo en un grupo; se abre WhatsApp con el mensaje armado (y la foto, si el teléfono deja
// compartir archivos) para que la persona elija el grupo y lo envíe
function textoWa(d) {
  return [`🔎 *Producto que busca un cliente*`, `*${d.prod}*`, `${(NUE_TIPO[d.tipo] || "").replace(/^\S+ /, "")}${d.cant ? ` · pedían ${d.cant}` : ""}`,
    d.nota ? `📝 ${d.nota}` : "", `🏪 ${d.suc ? corto(d.suc) : "Abastecimiento"} · ${d.porNombre || ""}`, `Ver en la página: ${location.origin}`].filter(Boolean).join("\n");
}
async function compartirWa(d) {
  const texto = textoWa(d), foto = d.foto ? S.nueFotos.get(d.id) : "";
  if (foto && navigator.canShare) {
    try {
      const blob = await (await fetch(foto)).blob(), file = new File([blob], "receta.jpg", { type: blob.type || "image/jpeg" });
      if (navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], text: texto }); return; }
    } catch (e) { if (e?.name === "AbortError") return; }
  }
  window.open("https://wa.me/?text=" + encodeURIComponent(texto), "_blank");
}
$("nueOkDlg").addEventListener("click", e => {
  if (e.target.closest("#nueOkWa")) { compartirWa(S.nueWa); $("nueOkDlg").close(); return; }
  if (e.target.closest("[data-cerrar-dlg]") || e.target === $("nueOkDlg")) $("nueOkDlg").close();
});
$("nueLista").addEventListener("click", e => {
  const b = e.target.closest("[data-nuewa]"); if (!b) return; const d = (S.nue || []).find(x => x.id === b.dataset.nuewa); if (d) compartirWa(d);
});

/* ===================== instalar como app en el celular ===================== */
// Android/Chrome: botón «Descargar la app» (el aviso de instalación del navegador). iPhone: se explica cómo agregarla a inicio.
const enApp = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone;
const esIOS = /iPhone|iPad|iPod/i.test(navigator.userAgent), esCel = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
let pedirInstalar = null;
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
function mostrarInstalar() {
  let no = false; try { no = localStorage.getItem("inst_no") === "1"; } catch {}
  const directo = new URLSearchParams(location.search).has("m");
  $("instalar").hidden = !esCel || enApp() || (no && !directo) || !(pedirInstalar || esIOS);
  if (esIOS && !pedirInstalar) { $("instTxt").innerHTML = "📲 Para instalar la app: toque <b>Compartir</b> (el cuadro con flecha ⬆) y luego <b>«Agregar a inicio»</b>."; $("instBtn").hidden = true; }
}
addEventListener("beforeinstallprompt", e => { e.preventDefault(); pedirInstalar = e; mostrarInstalar(); });
addEventListener("appinstalled", () => { pedirInstalar = null; $("instalar").hidden = true; toast("App instalada: búsquela en la pantalla de su celular"); });
$("instBtn").addEventListener("click", async () => { if (!pedirInstalar) return; pedirInstalar.prompt(); await pedirInstalar.userChoice.catch(() => {}); pedirInstalar = null; mostrarInstalar(); });
$("instNo").addEventListener("click", () => { $("instalar").hidden = true; try { localStorage.setItem("inst_no", "1"); } catch {} });
mostrarInstalar();
// administrador: copiar el enlace del módulo para mandarlo a las sucursales
$("nueLink")?.addEventListener("click", async () => {
  const url = location.origin + location.pathname + "?m=nuevos";
  try { await navigator.clipboard.writeText(url); toast("Enlace copiado: " + url); } catch { prompt("Copie este enlace:", url); }
});

/* ===================== menú plegable en el celular ===================== */
// En pantallas angostas el menú de módulos se esconde detrás de «☰ <módulo actual>»; al elegir uno se vuelve a plegar.
function pintarMenuBtn() {
  const v = VISTAS.find(x => x.vista === S.vista);
  $("menuTxt").textContent = S.vista === "vInicio" ? "Menú principal" : v ? v.nombre : S.vista === "vQuimico" || S.vista === "vAdmin" ? "Bloqueos" : S.vista === "vUsuarios" ? "Usuarios" : "Menú";
}
// se cierra al hacer clic fuera del menú o con Esc
document.addEventListener("click", e => { if (document.body.classList.contains("nav-abierta") && !e.target.closest("#nav, #menuBtn")) { document.body.classList.remove("nav-abierta"); $("menuBtn").setAttribute("aria-expanded", "false"); } });
document.addEventListener("keydown", e => { if (e.key === "Escape" && document.body.classList.contains("nav-abierta")) { document.body.classList.remove("nav-abierta"); $("menuBtn").setAttribute("aria-expanded", "false"); } });
$("menuBtn").addEventListener("click", () => { const ab = document.body.classList.toggle("nav-abierta"); $("menuBtn").setAttribute("aria-expanded", ab); });
$("nav").addEventListener("click", e => {
  if (!e.target.closest("[data-ir]")) return;
  document.body.classList.remove("nav-abierta"); $("menuBtn").setAttribute("aria-expanded", "false");
  // ir al menú principal desde el modo celular: se deja de abrir directo el módulo
  if (e.target.closest("[data-ir]").dataset.ir === "vInicio") { try { localStorage.removeItem("modo_m"); } catch {} document.body.classList.remove("modo-cel"); }
});

/* ===================== aviso cuando otro registra un producto buscado ===================== */
// Con la página abierta (aunque esté en otra pestaña o minimizada): sonido, notificación del navegador y número en el menú.
const nueMs = d => d.creado?.toMillis?.() || 0;
const nueVisto = () => { try { return +localStorage.getItem("nue_visto") || 0; } catch { return 0; } };
const nueSinVer = () => (S.nue || []).filter(d => d.porUid !== S.perfil?.uid && nueMs(d) > nueVisto()).length;
function marcarNueVisto() {
  const m = Math.max(0, ...(S.nue || []).map(nueMs)); if (!m) return;
  try { if (m > nueVisto()) { localStorage.setItem("nue_visto", String(m)); pintarNav(); } } catch {}
  if (document.title.startsWith("(")) document.title = document.title.replace(/^\(\d+\)\s*/, "");
}
let audioCtx = null;
// el navegador solo deja sonar después de que la persona tocó la página alguna vez
addEventListener("pointerdown", () => { try { audioCtx ??= new (window.AudioContext || window.webkitAudioContext)(); audioCtx.resume(); } catch {} }, { once: true });
function sonarAviso() {
  try {
    audioCtx ??= new (window.AudioContext || window.webkitAudioContext)();
    const t = audioCtx.currentTime;
    [[880, 0], [1320, 0.13]].forEach(([f, d]) => {   // «ding-ding» corto, como un mensaje
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.type = "sine"; o.frequency.value = f; o.connect(g); g.connect(audioCtx.destination);
      g.gain.setValueAtTime(0.0001, t + d); g.gain.exponentialRampToValueAtTime(0.35, t + d + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + d + 0.28);
      o.start(t + d); o.stop(t + d + 0.3);
    });
  } catch {}
  try { navigator.vibrate?.([120, 80, 120]); } catch {}
}
function alertarNue(d) {
  sonarAviso();
  const quien = `${d.suc ? corto(d.suc) : "Abastecimiento"} · ${d.porNombre || ""}`;
  toast(`🔔 Nuevo: ${d.prod} (${quien})`);
  if (S.vista !== "vNue" || document.hidden) {
    const n = nueSinVer(); document.title = `(${n || 1}) ` + document.title.replace(/^\(\d+\)\s*/, "");
  }
  if ("Notification" in window && Notification.permission === "granted" && (document.hidden || S.vista !== "vNue")) {
    try {
      const nt = new Notification("🔎 Producto que busca un cliente", { body: `${d.prod}\n${quien}`, icon: "iconos/icono-192.png", tag: "nue-" + d.id });
      nt.onclick = () => { focus(); ir("vNue"); nt.close(); };
    } catch {}
  }
}
addEventListener("focus", () => { if (S.vista === "vNue") marcarNueVisto(); });
// botón para activar las notificaciones del navegador (lo tiene que pedir la persona con un toque)
function pintarAlertasBtn() {
  const b = $("nueAlertas"); if (!b) return;
  const p = "Notification" in window ? Notification.permission : "no";
  b.hidden = p === "granted" || p === "no";
  b.textContent = p === "denied" ? "🔕 Notificaciones bloqueadas en este navegador" : "🔔 Activar alertas";
  b.disabled = p === "denied";
}
$("nueAlertas").addEventListener("click", async () => {
  sonarAviso();   // de paso prueba el sonido
  try { await Notification.requestPermission(); } catch {}
  pintarAlertasBtn();
  if (Notification.permission === "granted") toast("Alertas activadas: sonará cuando otra sucursal registre algo");
});
pintarAlertasBtn();

/* ===================== editor de flujogramas ===================== */
// flujogramas/{id} = { nombre, nodos: [...], lineas: [...], actualizado, porNombre } (el dibujo lo maneja flued.js)
let FE = null;
S.fe = { lista: [], id: "", guardado: true };
const feIcono = k => `<svg viewBox="0 0 44 30" class="fe-ico">${svgDe({ nodos: [{ id: "i", k, x: 22, y: 15, w: k === "con" ? 22 : 38, h: k === "con" ? 22 : 22, t: k === "texto" ? "Aa" : "", c: "" }], lineas: [] }, {}, [0, 0, 44, 30]).replace(/^<svg[^>]*>|<\/svg>$/g, "")}</svg>`;
async function abrirFlued() {
  if (!FE) {
    // el panel se vuelve a pintar al cambiar de selección (no mientras se escribe en él)
    FE = crearEditor($("feLienzo"), { alCambiar: () => { if (!S.fe.escribiendo) pintarFeProps(); pintarFeTot(); feSucio(); } });
    $("fePaleta").innerHTML = FORMAS.map(([k, t]) => `<button type="button" class="fe-forma" data-feadd="${k}" title="${esc(t)}">${feIcono(k)}<small>${esc(t)}</small></button>`).join("");
    $("feLienzo").addEventListener("fe-editar", () => setTimeout(() => $("feTxt")?.focus(), 30));
  }
  if (S.fe.listo) return;   // render() se llama seguido: la lista se lee una sola vez
  S.fe.listo = true;
  try {
    const q = await getDocs(collection(db, "flujogramas"));
    S.fe.lista = q.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => String(a.nombre).localeCompare(String(b.nombre), "es"));
    // la primera vez se guarda el flujograma que se venía armando en SmartDraw
    if (!S.fe.lista.length && !S.prev) {
      const id = "abastecimiento-" + Date.now().toString(36), d = { nombre: "Flujograma de abastecimiento (SmartDraw)", ...ejemploAbastecimiento() };
      await setDoc(doc(db, "flujogramas", id), { ...d, actualizado: serverTimestamp(), porNombre: S.perfil.nombre || S.perfil.usuario || "" });
      S.fe.lista = [{ id, ...d }];
    }
    msg("feMsg", "");
  } catch (e) { msg("feMsg", textoError(e), true); }
  if (!S.fe.id || !S.fe.lista.some(x => x.id === S.fe.id)) feCargar(S.fe.lista[0]?.id || "");
  pintarFeLista();
}
function pintarFeLista() {
  $("feSel").innerHTML = S.fe.lista.length ? S.fe.lista.map(x => `<option value="${esc(x.id)}" ${x.id === S.fe.id ? "selected" : ""}>${esc(x.nombre || "Sin nombre")}</option>`).join("") : '<option value="">(sin flujogramas)</option>';
}
function feCargar(id) {
  const d = S.fe.lista.find(x => x.id === id); S.fe.id = id; S.fe.guardado = true;
  FE.cargar(d || { nodos: [], lineas: [] }); pintarFeEstado(); pintarFeProps(); pintarFeTot();
}
let feT = 0;
function feSucio() { S.fe.guardado = false; pintarFeEstado(); clearTimeout(feT); feT = setTimeout(feGuardar, 1500); }   // se guarda solo
async function feGuardar() {
  if (!S.fe.id || S.fe.guardado) return;
  const d = FE.datos(), x = S.fe.lista.find(y => y.id === S.fe.id); if (!x) return;
  $("feEstado").textContent = "Guardando…";
  try {
    await setDoc(doc(db, "flujogramas", S.fe.id), { nombre: x.nombre, nodos: d.nodos, lineas: d.lineas, areas: d.areas || [], actualizado: serverTimestamp(), porNombre: S.perfil.nombre || S.perfil.usuario || "" });
    Object.assign(x, d); S.fe.guardado = true;
  } catch (e) { toast(textoError(e)); }
  pintarFeEstado();
}
const pintarFeTot = () => { const t = FE ? totalMin(FE.datos()) : 0; $("feTot").textContent = t ? "⏱ Total: " + fmtMin(t) : ""; };
const pintarFeEstado = () => { $("feEstado").textContent = S.fe.guardado ? "✓ Guardado" : "Cambios sin guardar…"; $("feEstado").className = "fe-estado" + (S.fe.guardado ? " ok" : ""); };
function pintarFeProps() {
  const n = FE.nodoSel(), l = FE.lineaSel(), box = $("feProps");
  $("feCon").setAttribute("aria-pressed", FE.modo() === "con");
  $("feAyuda").textContent = FE.modo() === "con" ? (FE.sel().a ? "Ahora toque la figura de destino." : "Toque la figura de origen.") : "";
  if (n) {
    box.innerHTML = `<h4>Figura</h4>
      <label>Texto<textarea id="feTxt" rows="3">${esc(n.t)}</textarea></label>
      <label>Tiempo</label><div class="fe-dos"><input id="feTm" type="number" min="0" step="any" value="${esc(isNaN(parseFloat(n.tm)) ? "" : n.tm)}" placeholder="p. ej. 15">
        <select id="feTu">${UNIDADES.map(([k, t]) => `<option value="${k}" ${(n.tu || "min") === k ? "selected" : ""}>${t}</option>`).join("")}</select></div>
      <label>Forma<select id="feK">${FORMAS.map(([k, t]) => `<option value="${k}" ${k === n.k ? "selected" : ""}>${esc(t)}</option>`).join("")}</select></label>
      <label>Área (color)</label>
      <div class="fe-areas">${COLORES.map(c => { const a = FE.areas().find(x => x.c === c); return `<button type="button" data-fecol="${c}" class="${(n.c || "#FFFFFF") === c ? "sel" : ""}"><i style="background:${c}"></i>${c === "#FFFFFF" ? "Sin área" : esc(a?.n || "(sin nombre)")}</button>`; }).join("")}</div>
      <div class="fe-dos"><label>Ancho<input id="feW" type="number" value="${n.w}" min="30"></label><label>Alto<input id="feH" type="number" value="${n.h}" min="24"></label></div>
      <div class="fe-bots"><button type="button" class="btn sm" id="feDup">⧉ Duplicar</button><button type="button" class="btn sm peligro" id="feBorrar">🗑 Borrar</button></div>`;
  } else if (l) {
    const lados = (id, v) => `<div class="fe-lados" data-felado="${id}">${[["", "Auto"], ["t", "↑"], ["r", "→"], ["b", "↓"], ["l", "←"]].map(([k, t]) => `<button type="button" data-v="${k}" aria-pressed="${(v || "") === k}">${t}</button>`).join("")}</div>`;
    box.innerHTML = `<h4>Flecha</h4>
      <label>Etiqueta<input id="feLt" value="${esc(l.t || "")}" placeholder="Sí, No…"></label>
      <div class="fe-bots"><button type="button" class="btn sm" data-felt="Sí">Sí</button><button type="button" class="btn sm" data-felt="No">No</button><button type="button" class="btn sm" data-felt="">Sin texto</button></div>
      <label>Sale por</label>${lados("pa", l.pa)}<label>Llega por</label>${lados("pb", l.pb)}
      <div class="fe-bots"><button type="button" class="btn sm" id="feInv">⇄ Invertir</button><button type="button" class="btn sm peligro" id="feBorrar">🗑 Borrar</button></div>`;
  } else box.innerHTML = `<h4>Áreas de la leyenda</h4><p class="muted fe-mini">Cada color es un área. Escriba el nombre; en la leyenda salen las áreas con nombre que se usan.</p>
      <div class="fe-arealist">${FE.areas().map((a, i) => `<label class="fe-arow"><i style="background:${a.c}"></i><input data-feareai="${i}" value="${esc(a.n)}" placeholder="Nombre del área"></label>`).join("")}</div>
      <h4 style="margin-top:14px">Cómo se usa</h4><ul class="fe-guia">
      <li><b>Agregar:</b> toque una figura de la izquierda. Si tiene una figura elegida, la nueva se pone a su lado y se conecta sola.</li>
      <li><b>Mover:</b> arrastre la figura. <b>Tamaño:</b> el cuadrito verde de la esquina.</li>
      <li><b>Flechas:</b> «↗ Conectar» y toque origen y destino. Toque la flecha para ponerle Sí/No o cambiar por dónde sale y llega.</li>
      <li><b>Texto, tiempo (minutos, horas o días) y área:</b> doble clic en la figura.</li>
      <li><b>Mover el dibujo:</b> arrastre el fondo. <b>Zoom:</b> rueda del mouse o los botones.</li>
      <li><b>Atajos:</b> Supr borra · Ctrl+Z deshace · Ctrl+D duplica · flechas del teclado mueven.</li>
      <li>Se guarda solo.</li></ul>`;
}
$("fePaleta").addEventListener("click", e => { const b = e.target.closest("[data-feadd]"); if (b && FE) FE.agregar(b.dataset.feadd); });
$("feProps").addEventListener("input", e => {
  const id = e.target.id; S.fe.escribiendo = true;
  if (id === "feTxt") FE.cambiar({ t: e.target.value }); else if (id === "feTm") FE.cambiar({ tm: e.target.value === "" ? "" : Math.max(0, +e.target.value || 0) });
  else if (e.target.dataset.feareai != null) FE.ponerArea(+e.target.dataset.feareai, { n: e.target.value.slice(0, 40) });
  else if (id === "feW" || id === "feH") FE.cambiar({ [id === "feW" ? "w" : "h"]: Math.max(24, +e.target.value || 0) });
  else if (id === "feLt") FE.cambiar({ t: e.target.value });
  S.fe.escribiendo = false;
});
$("feProps").addEventListener("change", e => { if (e.target.id === "feK") FE.cambiar({ k: e.target.value }); else if (e.target.id === "feTu") FE.cambiar({ tu: e.target.value }); });
$("feProps").addEventListener("click", e => {
  const c = e.target.closest("[data-fecol]"); if (c) return FE.cambiar({ c: c.dataset.fecol === "#FFFFFF" ? "" : c.dataset.fecol });
  const lt = e.target.closest("[data-felt]"); if (lt) return FE.cambiar({ t: lt.dataset.felt });
  const ld = e.target.closest("[data-felado] [data-v]"); if (ld) return FE.cambiar({ [ld.closest("[data-felado]").dataset.felado]: ld.dataset.v });
  if (e.target.closest("#feDup")) return FE.duplicar();
  if (e.target.closest("#feInv")) return FE.invertir();
  if (e.target.closest("#feBorrar")) return FE.borrar();
});
$("feCon").addEventListener("click", () => FE.conectar());
$("feDes").addEventListener("click", () => FE.deshacer());
$("feReh").addEventListener("click", () => FE.rehacer());
$("feMas").addEventListener("click", () => FE.zoom(1 / 1.25));
$("feMenos").addEventListener("click", () => FE.zoom(1.25));
$("feAjus").addEventListener("click", () => FE.ajustar());
$("fe100").addEventListener("click", () => FE.real());
// pantalla completa: el editor ocupa toda la pantalla (Esc o el mismo botón para salir)
function fePantalla(on) {
  document.body.classList.toggle("fe-full", on); $("feFull").textContent = on ? "✕ Salir de pantalla completa" : "⛶ Pantalla completa";
  try { if (on && !document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {}); else if (!on && document.fullscreenElement) document.exitFullscreen?.().catch(() => {}); } catch {}
}
$("feFull").addEventListener("click", () => fePantalla(!document.body.classList.contains("fe-full")));
document.addEventListener("fullscreenchange", () => { if (!document.fullscreenElement && document.body.classList.contains("fe-full")) fePantalla(false); });
$("feSel").addEventListener("change", async e => { await feGuardar(); feCargar(e.target.value); });
$("feNuevo").addEventListener("click", async () => {
  const nombre = prompt("Nombre del nuevo flujograma:", "Nuevo flujograma"); if (!nombre) return;
  await feGuardar();
  const id = "f-" + Date.now().toString(36), d = { nombre: nombre.trim().slice(0, 80), nodos: [{ id: "ini", k: "term", x: 200, y: 200, w: 100, h: 40, t: "Inicio", tm: "", c: "" }], lineas: [] };
  try { await setDoc(doc(db, "flujogramas", id), { ...d, actualizado: serverTimestamp(), porNombre: S.perfil.nombre || S.perfil.usuario || "" }); S.fe.lista.push({ id, ...d }); pintarFeLista(); feCargar(id); pintarFeLista(); }
  catch (x) { toast(textoError(x)); }
});
$("feRen").addEventListener("click", async () => {
  const x = S.fe.lista.find(y => y.id === S.fe.id); if (!x) return;
  const nombre = prompt("Nuevo nombre:", x.nombre); if (!nombre) return;
  x.nombre = nombre.trim().slice(0, 80); S.fe.guardado = false; await feGuardar(); pintarFeLista();
});
$("feCopia").addEventListener("click", async () => {
  const x = S.fe.lista.find(y => y.id === S.fe.id); if (!x) return; await feGuardar();
  const id = "f-" + Date.now().toString(36), d = { nombre: (x.nombre + " (copia)").slice(0, 80), ...FE.datos() };
  try { await setDoc(doc(db, "flujogramas", id), { ...d, actualizado: serverTimestamp(), porNombre: S.perfil.nombre || S.perfil.usuario || "" }); S.fe.lista.push({ id, ...d }); feCargar(id); pintarFeLista(); toast("Copia creada"); }
  catch (e) { toast(textoError(e)); }
});
$("feBorrarF").addEventListener("click", async () => {
  const x = S.fe.lista.find(y => y.id === S.fe.id); if (!x || !confirm(`¿Borrar el flujograma «${x.nombre}»? No se puede deshacer.`)) return;
  try { await deleteDoc(doc(db, "flujogramas", x.id)); S.fe.lista = S.fe.lista.filter(y => y.id !== x.id); feCargar(S.fe.lista[0]?.id || ""); pintarFeLista(); } catch (e) { toast(textoError(e)); }
});
// exportar: imagen PNG (alta resolución) o imprimir / guardar como PDF
function feSvgSuelto() { const s = FE.svg(); return s.replace('class="fe-svg"', `class="fe-svg" width="${limites(FE.datos())[2]}" height="${limites(FE.datos())[3]}"`); }
$("fePng").addEventListener("click", () => {
  const nombre = (S.fe.lista.find(y => y.id === S.fe.id)?.nombre || "flujograma").replace(/[^\w\- áéíóúñ]+/gi, "_");
  const [, , w, h] = limites(FE.datos()), k = 2.5, img = new Image();
  img.onload = () => { const c = document.createElement("canvas"); c.width = w * k; c.height = h * k; const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
    const a = document.createElement("a"); a.href = c.toDataURL("image/png"); a.download = nombre + ".png"; a.click(); };
  img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(feSvgSuelto());
});
$("feImp").addEventListener("click", () => {
  const nombre = S.fe.lista.find(y => y.id === S.fe.id)?.nombre || "Flujograma", v = open("", "_blank"); if (!v) return toast("Permita las ventanas emergentes para imprimir");
  v.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(nombre)}</title><style>@page{size:A4 landscape;margin:10mm}body{margin:0;font-family:system-ui}h1{font-size:16px;margin:0 0 8px}svg{width:100%;height:auto}</style></head><body><h1>${esc(nombre)}</h1>${FE.svg()}<script>setTimeout(()=>print(),300)<\/script></body></html>`);
  v.document.close();
});
addEventListener("keydown", e => { if (S.vista === "vFlued" && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { e.preventDefault(); clearTimeout(feT); feGuardar(); } });
addEventListener("beforeunload", e => { if (S.vista === "vFlued" && !S.fe.guardado) { feGuardar(); e.preventDefault(); } });

/* ===================== rutas de reparto ===================== */
// rutas/config = { puntos: [{ id, n, u (texto), lat, lon, salida }], grupos: [{ id, n, ids: [...], modelo }] }
S.ru = { listo: false, puntos: [], grupos: [], ver: "", res: new Map() };
const ruId = () => Math.random().toString(36).slice(2, 9);
const ruSalida = () => S.ru.puntos.find(p => p.salida && p.lat != null) || S.ru.puntos.find(p => p.lat != null);
const ruPt = id => S.ru.puntos.find(p => p.id === id);
const ruColor = g => COLORES_G[S.ru.grupos.indexOf(g) % COLORES_G.length];
let ruMapa = null, ruCapa = null, ruT = null;
async function abrirRutas() {
  if (S.ru.listo) return;
  S.ru.listo = true;
  try {
    const d = await getDoc(doc(db, "rutas", "config"));
    if (d.exists()) { const x = d.data(); S.ru.puntos = x.puntos || []; S.ru.grupos = x.grupos || []; }
  } catch (e) { msg("ruMsg", "No se pudieron leer las rutas guardadas (" + textoError(e) + "). Se muestran las ubicaciones iniciales.", true); }
  if (!S.ru.puntos.length) S.ru.puntos = PUNTOS_INICIALES.map(([n, u, salida]) => { const [lat, lon] = leerUbicacion(u); return { id: ruId(), n, u, lat, lon, salida: !!salida }; });
  if (!S.ru.grupos.length) {
    const id = n => S.ru.puntos.find(p => p.n === n)?.id;
    S.ru.grupos = [{ id: ruId(), n: "Grupo 1", ids: ["PARRA", "PIOPATA", "SUMAR"].map(id).filter(Boolean), modelo: "auto" }];
  }
  pintarRuPts(); pintarRuGrupos(); calcRutas();
  try {
    const L = await cargarLeaflet();
    ruMapa = L.map("ruMapa", { scrollWheelZoom: true }).setView([-12.066, -75.21], 13);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "© OpenStreetMap" }).addTo(ruMapa);
    ruCapa = L.layerGroup().addTo(ruMapa);
    pintarRuMapa(true);
  } catch (e) { $("ruMapa").innerHTML = `<p class="muted" style="padding:20px">No se pudo cargar el mapa: ${esc(e.message)}. Los enlaces de Google Maps siguen funcionando.</p>`; }
}
function ruGuardar() {
  $("ruEst").textContent = "Guardando…"; clearTimeout(ruT);
  ruT = setTimeout(async () => {
    try {
      await setDoc(doc(db, "rutas", "config"), { puntos: S.ru.puntos, grupos: S.ru.grupos, actualizado: serverTimestamp(), porNombre: S.perfil?.nombre || S.perfil?.usuario || "" });
      $("ruEst").textContent = "✓ Guardado " + new Date().toLocaleTimeString("es-PE", { hour: "2-digit", minute: "2-digit" });
    } catch (e) { $("ruEst").textContent = "⚠ No se guardó: " + (e.code === "permission-denied" ? "falta publicar las reglas nuevas (firestore.rules)." : textoError(e)); }
  }, 700);
}
function pintarRuPts() {
  $("ruPts").innerHTML = `<thead><tr><th title="Punto de salida y regreso">Salida</th><th>Nombre</th><th>Ubicación</th><th></th></tr></thead><tbody>` +
    S.ru.puntos.map(p => `<tr data-pid="${p.id}"><td style="text-align:center"><input type="radio" name="ruSal" data-rsal ${p.salida ? "checked" : ""} title="Punto de salida y regreso"></td>
      <td><input type="text" data-rn value="${esc(p.n)}" maxlength="40"></td>
      <td class="ru-ub"><input type="text" data-ru value="${esc(p.u || (p.lat != null ? fmtDMS(p.lat, p.lon) : ""))}" class="${p.lat == null ? "mal" : ""}" placeholder="12°04'09.34&quot;S 75°12'34.34&quot;W"></td>
      <td><button class="btn sm peligro" type="button" data-rdel title="Quitar">🗑</button></td></tr>`).join("") + "</tbody>";
}
function pintarRuGrupos() {
  const sal = ruSalida(), usados = new Map(); S.ru.grupos.forEach(g => g.ids.forEach(i => usados.set(i, g)));
  $("ruGrupos").innerHTML = S.ru.grupos.map(g => `<div class="ru-g${S.ru.ver === g.id ? " sel" : ""}" data-gid="${g.id}" style="--gc:${ruColor(g)}">
      <div class="ru-g-top"><input type="text" data-gn value="${esc(g.n)}" maxlength="40" aria-label="Nombre del grupo">
        <select data-gm title="Método para ordenar la ruta">${MODELOS.map(([v, t]) => `<option value="${v}" ${v === (g.modelo || "auto") ? "selected" : ""}>${esc(t)}</option>`).join("")}</select>
        <button class="btn sm peligro" type="button" data-gdel title="Quitar grupo">🗑</button></div>
      <div class="ru-chips">${S.ru.puntos.filter(p => p !== sal && p.lat != null).map(p => { const en = g.ids.includes(p.id), otro = !en && usados.get(p.id);
        return `<button type="button" class="ru-chip${en ? " on" : ""}${otro ? " otro" : ""}" data-gp="${p.id}" title="${otro ? "Está en " + esc(otro.n) : ""}">${esc(p.n)}</button>`; }).join("")}</div>
      <div class="ru-res" data-gres>${g.ids.length ? "Calculando…" : '<span class="muted">Toque las sucursales de este grupo.</span>'}</div></div>`).join("")
    || '<p class="muted">No hay grupos. Use «Nuevo grupo».</p>';
}
// ruta de cada grupo con su método y, para comparar, lo que darían los demás métodos
async function calcRutas() {
  const sal = ruSalida(); if (!sal) return;
  for (const g of S.ru.grupos) {
    const pts = g.ids.map(ruPt).filter(p => p && p.lat != null && p !== sal), el = () => document.querySelector(`[data-gid="${g.id}"] [data-gres]`);
    if (!pts.length) { S.ru.res.delete(g.id); continue; }
    const firma = [sal, ...pts].map(p => p.lat + "," + p.lon).join(";") + "|" + g.modelo;
    let r = S.ru.res.get(g.id);
    if (!r || r.firma !== firma) {
      const M = await matriz([sal, ...pts]), idx = pts.map((_, i) => i + 1);
      const largo = (o, T) => { let d = 0, p = 0; for (const x of o) { d += T[p][x]; p = x; } return d + T[p][0]; };
      const o = ordenar(M.km, idx, g.modelo || "auto");
      const cmp = MODELOS.filter(([v]) => v !== "auto" && !(v === "exacto" && idx.length > 9)).map(([v, t]) => [v, t, largo(ordenar(M.km, idx, v), M.km)]);
      r = { firma, orden: o.map(i => pts[i - 1]), km: largo(o, M.km), min: M.min ? largo(o, M.min) : null, fuente: M.fuente, cmp };
      S.ru.res.set(g.id, r);
    }
    const e = el(); if (!e) continue;
    const mejor = Math.min(...r.cmp.map(c => c[2]));
    e.innerHTML = `<div class="ru-orden"><span>🏠 ${esc(sal.n)}</span> → ${r.orden.map((p, i) => `<span><i>${i + 1}</i>${esc(p.n)}</span>`).join(" → ")} → <span>🏠</span></div>
      <b class="km">${r.km.toFixed(1)} km</b>${r.min != null ? ` · ~${Math.round(r.min)} min manejando` : ""} <small class="muted">(${r.fuente === "calles" ? "por calles" : "aprox.: línea recta × 1,3"})</small>
      <div class="ru-cmp">Otros métodos: ${r.cmp.map(([v, t, d]) => `${esc(t.split(" (")[0].split(":")[0])} ${d <= mejor + 0.05 ? `<b>${d.toFixed(1)}</b>` : d.toFixed(1)}`).join(" · ")} km</div>
      <div class="ru-acc"><a class="btn sm primario" href="${esc(linkMaps(sal, r.orden))}" target="_blank" rel="noopener">📍 Abrir en Google Maps</a><button class="btn sm" type="button" data-gver>🗺 Ver en el mapa</button></div>`;
  }
  pintarRuMapa();
}
async function pintarRuMapa(encuadrar) {
  if (!ruMapa || !window.L) return;
  const L = window.L, sal = ruSalida(); ruCapa.clearLayers(); const lim = [];
  const ver = S.ru.ver ? S.ru.grupos.filter(g => g.id === S.ru.ver) : S.ru.grupos;
  const enRuta = new Set(ver.flatMap(g => g.ids));
  for (const p of S.ru.puntos) if (p.lat != null && p !== sal && !enRuta.has(p.id))
    L.circleMarker([p.lat, p.lon], { radius: 6, color: "#fff", weight: 2, fillColor: "#8a94a6", fillOpacity: 1 }).bindTooltip(p.n).addTo(ruCapa);
  if (sal) { L.marker([sal.lat, sal.lon], { icon: L.divIcon({ className: "", html: '<div class="ru-sal">🏠</div>', iconSize: [30, 30], iconAnchor: [15, 15] }), zIndexOffset: 1000 }).bindTooltip(sal.n, { permanent: false }).addTo(ruCapa); lim.push([sal.lat, sal.lon]); }
  $("ruLey").innerHTML = (sal ? `<span>🏠 ${esc(sal.n)} (salida)</span>` : "") + ver.map(g => { const r = S.ru.res.get(g.id); return r ? `<span><b style="color:${ruColor(g)}">━</b> ${esc(g.n)}: ${r.km.toFixed(1)} km</span>` : ""; }).join("")
    + (S.ru.ver ? ` <button class="btn sm" type="button" id="ruLeyTodos">Ver todos</button>` : "");
  for (const g of ver) {
    const r = S.ru.res.get(g.id); if (!r || !sal) continue; const c = ruColor(g);
    r.orden.forEach((p, i) => { lim.push([p.lat, p.lon]);
      L.marker([p.lat, p.lon], { icon: L.divIcon({ className: "", html: `<div class="ru-num" style="background:${c}">${i + 1}</div>`, iconSize: [24, 24], iconAnchor: [12, 12] }) }).bindTooltip(`${g.n} · ${i + 1}. ${p.n}`).addTo(ruCapa); });
    const linea = L.polyline([[sal.lat, sal.lon], ...r.orden.map(p => [p.lat, p.lon]), [sal.lat, sal.lon]], { color: c, weight: 4, opacity: .55, dashArray: "6 8" }).addTo(ruCapa);
    trazo([sal, ...r.orden, sal]).then(t => { if (!ruCapa.hasLayer(linea)) return; ruCapa.removeLayer(linea); L.polyline(t, { color: c, weight: 5, opacity: .85 }).addTo(ruCapa); });
  }
  if ((encuadrar || S.ru.ver) && lim.length) ruMapa.fitBounds(lim, { padding: [30, 30], maxZoom: 16 });
  setTimeout(() => ruMapa.invalidateSize(), 50);
}
$("ruPts").addEventListener("change", e => {
  const tr = e.target.closest("[data-pid]"); if (!tr) return; const p = ruPt(tr.dataset.pid); if (!p) return;
  if (e.target.matches("[data-rn]")) p.n = e.target.value.trim().slice(0, 40) || "Sin nombre";
  else if (e.target.matches("[data-ru]")) { const v = leerUbicacion(e.target.value); p.u = e.target.value.trim(); [p.lat, p.lon] = v || [null, null]; e.target.classList.toggle("mal", !v); if (!v) return msg("ruMsg", `No se entiende la ubicación de ${p.n}. Use 12°04'09.34"S 75°12'34.34"W o -12.0692, -75.2095.`, true); msg("ruMsg", ""); }
  else if (e.target.matches("[data-rsal]")) S.ru.puntos.forEach(x => x.salida = x === p);
  S.ru.res.clear(); pintarRuGrupos(); calcRutas(); ruGuardar();
});
$("ruPts").addEventListener("click", e => {
  const b = e.target.closest("[data-rdel]"); if (!b) return; const p = ruPt(b.closest("[data-pid]").dataset.pid);
  if (!p || !confirm(`¿Quitar ${p.n} de las ubicaciones?`)) return;
  S.ru.puntos = S.ru.puntos.filter(x => x !== p); S.ru.grupos.forEach(g => g.ids = g.ids.filter(i => i !== p.id));
  if (p.salida && S.ru.puntos[0]) S.ru.puntos[0].salida = true;
  S.ru.res.clear(); pintarRuPts(); pintarRuGrupos(); calcRutas(); ruGuardar();
});
$("ruNuevoP").addEventListener("click", () => {
  S.ru.puntos.push({ id: ruId(), n: "Nueva sucursal", u: "", lat: null, lon: null, salida: false }); pintarRuPts(); pintarRuGrupos();
  const ins = $("ruPts").querySelectorAll("[data-rn]"); ins[ins.length - 1]?.select();
});
$("ruNuevoG").addEventListener("click", () => {
  const g = { id: ruId(), n: "Grupo " + (S.ru.grupos.length + 1), ids: [], modelo: "auto" }; S.ru.grupos.push(g); S.ru.ver = g.id; pintarRuGrupos(); pintarRuMapa(); ruGuardar();
});
const ruVerTodos = () => { S.ru.ver = ""; pintarRuGrupos(); calcRutas(); pintarRuMapa(true); };
$("ruTodosG").addEventListener("click", ruVerTodos);
$("ruLey").addEventListener("click", e => { if (e.target.closest("#ruLeyTodos")) ruVerTodos(); });
$("ruGrupos").addEventListener("click", e => {
  const caja = e.target.closest("[data-gid]"); if (!caja) return; const g = S.ru.grupos.find(x => x.id === caja.dataset.gid); if (!g) return;
  const ch = e.target.closest("[data-gp]");
  if (ch) { const id = ch.dataset.gp; g.ids = g.ids.includes(id) ? g.ids.filter(i => i !== id) : [...g.ids, id]; S.ru.ver = g.id; pintarRuGrupos(); calcRutas(); ruGuardar(); return; }
  if (e.target.closest("[data-gdel]")) { if (!confirm(`¿Quitar ${g.n}?`)) return; S.ru.grupos = S.ru.grupos.filter(x => x !== g); S.ru.res.delete(g.id); if (S.ru.ver === g.id) S.ru.ver = ""; pintarRuGrupos(); calcRutas(); ruGuardar(); return; }
  if (e.target.closest("[data-gver]")) { S.ru.ver = g.id; document.querySelectorAll(".ru-g").forEach(x => x.classList.toggle("sel", x.dataset.gid === g.id)); pintarRuMapa(true); if (innerWidth < 980) $("ruMapa").scrollIntoView({ behavior: "smooth" }); }
});
$("ruGrupos").addEventListener("change", e => {
  const caja = e.target.closest("[data-gid]"); const g = caja && S.ru.grupos.find(x => x.id === caja.dataset.gid); if (!g) return;
  if (e.target.matches("[data-gn]")) { g.n = e.target.value.trim().slice(0, 40) || "Grupo"; pintarRuMapa(); }
  else if (e.target.matches("[data-gm]")) { g.modelo = e.target.value; calcRutas(); }
  ruGuardar();
});

// ═════════ PSICOTRÓPICOS: balance trimestral para DIGEMID/DIRESA (DROG-PS-01, PS-05, PS-03, reporte e índice de documentos) ═════════
// Los datos salen del KARDEX que ya se sube (movimientos de «DROGUERIA FS» de cada producto psicotrópico): no hay que subir nada.
// En proy_config/psico_cfg (base de datos, no en el código): la lista de productos psicotrópicos, la ficha de cada uno (descripción,
// registro sanitario, F.F., unidades por caja), los destinos (dirección, razón social, RUC), el RUC de los proveedores y los datos del reporte.
S.ps = { cfg: null, rows: new Map(), tab: "bal", leyendo: "", leido: "" };
const PS_DROG = "DROGUERIA FS", PS_ROM = ["", "I", "II", "III", "IV"], PS_MES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "setiembre", "octubre", "noviembre", "diciembre"];
const psRango = (y, t) => [`${y}-${String((t - 1) * 3 + 1).padStart(2, "0")}-01`, `${y}-${String(t * 3).padStart(2, "0")}-31 99`];
const psFe = f => f ? `${+f.slice(8, 10)}/${f.slice(5, 7)}/${f.slice(0, 4)}` : "";
const psNom = c => S.karProd?.[c]?.[0] || prodCat(c)?.n || c;
const psEsAuto = n => /\(PSIC|\(PS\b|PSICOT|\bCTRL\b/i.test(n || "");
function psLista() { const L = new Set(S.ps.cfg?.lista || []), Q = new Set(S.ps.cfg?.quitar || []);
  for (const c of Object.keys(S.karProd || {})) if (psEsAuto(S.karProd[c]?.[0])) L.add(c); return [...L].filter(c => !Q.has(c)); }
function psFactor(n) { const s = String(n || "").toUpperCase();
  const m = /X\s*(\d+)\s*(?:TAB|COMP?|CAP|GRAG|AMP|PARCHE|SOB|FAR|$|\(|\s)/.exec(s.replace(/\d+(?:[.,]\d+)?\s*(MG|MCG|ML|G)\b/g, " "));
  if (/ML|GOTA|JBE|JARABE|SUSP|SOL\b/.test(s) && !/AMP|PARCHE|TAB|CAP/.test(s)) return 1; return m ? +m[1] || 1 : 1; }
function psFF(n) { const s = String(n || "").toUpperCase();
  return /PARCHE/.test(s) ? "PARCHE" : /AMP/.test(s) ? "AMP" : /GOTA/.test(s) ? "GOTAS" : /JBE|JARABE/.test(s) ? "JBE" : /SUSP/.test(s) ? "SUSP" : /CAP/.test(s) ? "CAPS" : /SUBL/.test(s) ? "TAB SUBL" : /TAB|COM|GRAG/.test(s) ? "TAB" : /ML/.test(s) ? "FCO" : ""; }
// unidades por caja: lo puesto a mano; si no, la fracción del kardex (unidades sueltas por caja); si no, del nombre
const psProd = c => { const p = S.ps.cfg?.prod?.[c] || {}, n = psNom(c), fr = +S.karProd?.[c]?.[1] || 0;
  return { d: p.d || n, rs: p.rs || "", ff: p.ff || psFF(n), f: +p.f || (fr > 1 ? fr : psFactor(n)), fAuto: !+p.f, n }; };
const psSuf = s => norm(s).replace(/^(ALMACEN|FS SOCORRO|FS)\s+/, "").replace(/[^A-Z0-9]/g, "");
function psDest(de) { const D = S.ps.cfg?.dest || {}, c = S.ps.cfg || {};
  const x = D[de] || Object.entries(D).find(([k]) => psSuf(k) && psSuf(k) === psSuf(de))?.[1] || {}, nuestra = /^(FS SOCORRO|ALMACEN)/i.test(de);
  return { rs: x.rs || (nuestra ? c.rsGrupo || c.razon || de : de), ruc: x.ruc || (nuestra ? c.ruc || "" : ""), dir: x.dir || "" }; }
const psRucProv = p => { const P = S.ps.cfg?.prov || {}, k = norm(p).replace(/[^A-Z0-9]/g, ""); return P[p] || Object.entries(P).find(([n]) => { const z = norm(n).replace(/[^A-Z0-9]/g, ""); return z && k && (z.startsWith(k.slice(0, 12)) || k.startsWith(z.slice(0, 12))); })?.[1] || ""; };
const psTipo = r => /^CARGO COMPRA/i.test(r.t) ? "compra" : /^CARGO/i.test(r.t) ? "ingO" : /^DESCARGO/i.test(r.t) ? (/DEVOL|AJUSTE/i.test(r.t) || /CANJE/i.test(r.de || "") ? "egrO" : "venta") : "";
const psDoc = r => String(r.doc || "").replace(/^(GR|FA|BV|NC|ND|TK)\s+/i, "").toUpperCase();
// lote: del último reporte de «Lotes y vencimientos» (el kardex no trae lote): salidas → el que vence primero; compras → el que vence último
const psLote = (c, ing) => { const l = (S.lot?.filas || []).filter(x => x[0] === c && x[3]).sort((a, b) => String(a[4]).localeCompare(String(b[4]))); return l.length ? (ing ? l[l.length - 1] : l[0])[3] : ""; };

function escucharPsico() { if (S.psSub) return; S.psSub = true; escucharLot();
  S.subs.push(onSnapshot(doc(db, "proy_config", "psico_cfg"), d => { S.ps.cfg = d.exists() ? d.data() : {}; if (S.vista === "vPsi") pintarPsi(); },
    e => { S.psSub = false; $("psEst").textContent = textoError(e); }));
  S.subs.push(() => { S.psSub = false; }); }
// lee del kardex guardado los movimientos de droguería de los psicotrópicos, desde el inicio del trimestre hasta hoy
async function psLeer(y, t, forzar) { const [ini] = psRango(y, t), k = `${ini}|${psLista().join(",")}`; if (!forzar && (S.ps.leido === k || S.ps.leyendo === k)) return; S.ps.leyendo = k;
  try { const w = await vnsFrame(), L = psLista(), out = new Map(); let i = 0;
    for (const c of L) { $("psEst").textContent = `Leyendo el kardex… ${++i} de ${L.length} productos`; const { movs } = await w.kardexMovimientos(c, ini.slice(0, 7));
      const fr = +S.karProd?.[c]?.[1] || 1, cajas = (e, m) => (+e || 0) + (+m || 0) / fr, dr = movs.filter(m => m.alm === PS_DROG);
      out.set(c, dr.map(m => { let de = m.cli || ""; if (!de && /ENVIO/i.test(m.tipo)) { const o = movs.find(x => x.alm !== PS_DROG && x.doc === m.doc && /ENVIO/i.test(x.tipo)); if (o) de = o.alm; }
        return { f: m.fecha, s: m.nk, c, t: String(m.tipo || "").replace(/\s+/g, " "), doc: m.doc, cli: m.cli || "", de, in: cajas(m.iE, m.iM), sa: cajas(m.sE, m.sM) }; })); }
    S.ps.rows = out; S.ps.leido = k; } catch (e) { $("psEst").textContent = e.message || String(e); } finally { if (S.ps.leyendo === k) S.ps.leyendo = ""; }
  if (S.vista === "vPsi") pintarPsi(); }

// BALANCE del trimestre: por producto, en UNIDADES (cajas × unidades por caja). Saldos: desde el stock actual de droguería hacia atrás.
function psCalc(y, t) { const [ini, fin] = psRango(y, t), bal = [], ing = [], egr = [];
  for (const c of psLista()) { const l = (S.ps.rows.get(c) || []).slice().sort((a, b) => a.f.localeCompare(b.f) || a.s - b.s), pr = psProd(c), F = pr.f;
    const cur = +(S.karStock?.[c]?.[PS_DROG]?.[0] || 0), net = r => r.in - r.sa;
    // anulaciones: un DESCARGO que vuelve a sumar quita la salida del mismo documento y cantidad
    for (const r of l) if (/^DESCARGO/i.test(r.t) && r.in > 0 && !r.sa) { const o = l.find(x => !x.anul && x !== r && /^DESCARGO/i.test(x.t) && Math.abs(x.sa - r.in) < 1e-6 && psDoc(x) === psDoc(r) && x.f <= r.f); if (o) { r.anul = o.anul = true; } }
    const despues = s => l.filter(r => r.f > s).reduce((a, r) => a + net(r), 0);
    const ant = Math.round((cur - despues(ini.slice(0, 10) + " 00:00:00") + 0) * F * 1000) / 1000, act = Math.round((cur - despues(fin)) * F * 1000) / 1000, dent = l.filter(r => r.f >= ini && r.f <= fin);
    if (!dent.length && !ant) continue;
    const b = { c, ...pr, ant, compra: 0, ingO: 0, venta: 0, egrO: 0, act };
    for (const r of dent) { if (r.anul) continue; const k = psTipo(r); if (!k) continue; const esI = k === "compra" || k === "ingO", q = Math.round((esI ? r.in - r.sa : r.sa - r.in) * F * 1000) / 1000; if (!q) continue; b[k] += q;
      if (esI) ing.push({ r, p: pr, q, k, lote: psLote(c, true), ruc: k === "compra" ? psRucProv(r.cli) : "" }); else egr.push({ r, p: pr, q, k, d: psDest(r.de), lote: psLote(c, false) }); }
    b.dif = Math.round((b.ant + b.compra + b.ingO - b.venta - b.egrO - b.act) * 100) / 100; b.neg = b.ant < -1e-6 || b.act < -1e-6; bal.push(b); }
  bal.sort((a, b) => a.d.localeCompare(b.d)); const o2 = (a, b) => a.p.d.localeCompare(b.p.d) || a.r.f.localeCompare(b.r.f); ing.sort(o2); egr.sort(o2);
  const D = { fac: new Map(), nc: new Map(), fs: new Map(), gr: new Map(), aj: new Map() };
  for (const x of ing) if (x.k === "compra") D.fac.set(psDoc(x.r), x.r); else if (!/AJUSTE/i.test(x.r.t)) D.gr.set(psDoc(x.r), x.r); else D.aj.set(psDoc(x.r), x.r);
  for (const x of egr) { const k = /DEVOL/i.test(x.r.t) ? "nc" : /AJUSTE/i.test(x.r.t) ? "aj" : /^T/i.test(psDoc(x.r)) ? "gr" : "fs"; D[k].set(psDoc(x.r), x.r); }
  return { bal, ing, egr, D, ini, fin }; }

function psCab(fmt, tit, sub, y, t) { const c = S.ps.cfg || {};
  return { fmt, tit, sub, izq: [["TRIMESTRE", PS_ROM[t]], ["RAZON SOCIAL", c.razon], ["NOMBRE COMERCIAL", c.nomCom], ["DIRECCION", c.dir], ["DIRECTOR TECNICO", c.dt], ["CELULAR D.T.", c.celDt]],
    der: [["AÑO", y], ["RUC", c.ruc], ["TELEFONO", c.tel], ["CORREO ELECTRONICO", c.correo]] }; }
const psTablas = (R, y, t) => {
  const bal = { cab: psCab("FORMATO DROG-PS-01", "CUADRO DE BALANCE DE PSICOTROPICOS", "DROGUERIAS, ALMACENES", y, t),
    th: [["N°", "DESCRIPCION DEL PRODUCTO Nombre genérico (comercial) concentración, presentación", "SALDO ANTERIOR", "INGRESOS", "", "EGRESOS", "", "SALDO ACTUAL"], ["", "", "", "COMPRA", "OTROS", "VENTA", "OTROS", ""]],
    filas: R.bal.map((b, i) => [i + 1, b.d, b.ant, b.compra, b.ingO || "", b.venta, b.egrO || "", b.act]) };
  const grp = (l, fila, ncol, qi) => { const o = []; let c = null, s = 0; const cierra = () => { if (c != null) { const t = Array(ncol).fill(""); t[1] = "TOTAL"; t[qi] = s; o.push({ tot: true, v: t }); } };
    for (const x of l) { if (x.r.c !== c) { cierra(); c = x.r.c; s = 0; } s += x.q; o.push({ v: fila(x) }); } cierra(); return o; };
  const ing = { cab: psCab("FORMATO DROG-PS-05", "SUSTENTO DE INGRESOS DE PSICOTROPICOS", "DROGUERIAS Y ALMACENES", y, t),
    th: [["FECHA", "DESCRIPCION DEL PRODUCTO Nombre genérico (comercial) concentración", "REGISTRO SANITARIO", "F.F", "LOTE", "CANT (X UNID)", "PROVEEDOR", "RUC", "N° FACTURA"]],
    filas: grp(R.ing, x => [psFe(x.r.f), x.p.d, x.p.rs, x.p.ff, x.lote, x.q, x.k === "compra" ? x.r.cli : `${x.r.de || x.r.cli || ""} (${x.r.t.toLowerCase()})`, x.ruc, psDoc(x.r)], 9, 5) };
  const egr = { cab: psCab("FORMATO DROG-PS-03", "SUSTENTO DE EGRESOS DE PSICOTROPICOS", "DROGUERIAS Y ALMACENES", y, t),
    th: [["FECHA", "DESCRIPCION DEL PRODUCTO (Nombre genérico)", "N° REG SANIT", "F.F", "LOTE", "CANT (X UNID)", "ESTABLECIMIENTO ATENDIDO", "RUC", "DIRECCION", "N° FACTURA / GUÍA"]],
    filas: grp(R.egr, x => [psFe(x.r.f), x.p.d, x.p.rs, x.p.ff, x.lote, x.q, x.q < 0 ? `ANULACIÓN de la ${psDoc(x.r)} (vuelve al stock)` : x.k === "egrO" ? `${x.d.rs}${/DEVOL/i.test(x.r.t) ? " (devolución)" : /AJUSTE/i.test(x.r.t) ? " (ajuste)" : ""}` : x.d.rs, x.d.ruc, x.d.dir, psDoc(x.r)], 10, 5) };
  return { bal, ing, egr }; };
function psCarta(y, t) { const c = S.ps.cfg || {}, f = c.fechaRep ? new Date(c.fechaRep + "T12:00") : new Date();
  return { lema: c.lema || "", num: c.numRep || "", a: c.para || "", asunto: `INFORME DE PSICOTROPICOS ${PS_ROM[t]} TRIMESTRE DEL AÑO ${y}`, asunto2: [c.nomCom || c.razon, c.dir].filter(Boolean).join(" "), at: c.atencion || "",
    fecha: `${f.getDate()} DE ${PS_MES[f.getMonth()].toUpperCase()} DEL ${f.getFullYear()}`,
    cuerpo: `Mediante la presente me dirijo a usted, cordialmente para saludarlo y al mismo tiempo informarle el BALANCE DE PSICOTROPICOS correspondiente al ${PS_ROM[t]} TRIMESTRE ${y} de ${c.nomCom || c.razon || ""}, ubicado en ${c.dir || ""}, así mismo se adjunta las copias de facturas correspondientes y copias de guías de remisión.` }; }
const psIndice = R => [["Facturas (compras)", R.D.fac], ["Notas de crédito (devoluciones al proveedor)", R.D.nc], ["Facturas de salida", R.D.fs], ["Guías de remisión", R.D.gr]]
  .map(([t, M]) => [t, [...M.values()].sort((a, b) => a.f.localeCompare(b.f)).map(r => ({ doc: psDoc(r), f: psFe(r.f), quien: r.cli || r.de || "" }))]);

function pintarPsi() { if (S.vista !== "vPsi") return; escucharPsico(); if (!S.catalogo.length) cargarCatalogo();
  const hoy = new Date(); if (!$("psAnio").options.length) { $("psAnio").innerHTML = [0, 1, 2].map(k => `<option>${hoy.getFullYear() - k}</option>`).join(""); const tq = Math.floor(hoy.getMonth() / 3) + 1; $("psTri").value = String(tq === 1 ? 4 : tq - 1); if (tq === 1) $("psAnio").value = String(hoy.getFullYear() - 1); }
  $("psTabs").querySelectorAll("[data-pst]").forEach(b => b.classList.toggle("act", b.dataset.pst === S.ps.tab));
  if (!S.ps.cfg || !S.karProd) { $("psBox").innerHTML = '<p class="muted">Leyendo…</p>'; return; }
  if (/#psi=/.test(location.hash)) return psDeEnlace();
  const y = +$("psAnio").value, t = +$("psTri").value, [ini] = psRango(y, t), K = `${ini}|${psLista().join(",")}`;
  if (S.ps.leido !== K) { psLeer(y, t); $("psBox").innerHTML = '<p class="muted">Leyendo los movimientos del kardex…</p>'; return; }
  const R = psCalc(y, t), T = psTablas(R, y, t), dif = R.bal.filter(b => b.neg), sinRs = R.bal.filter(b => !b.rs).length, sinD = [...new Set(R.egr.filter(x => !x.d.ruc || !x.d.dir).map(x => x.r.de))].filter(Boolean);
  const corte = Object.values(S.karStock || {}).reduce((m, s) => s?.[PS_DROG]?.[1] > m ? s[PS_DROG][1] : m, "");
  $("psEst").innerHTML = `${PS_ROM[t]} trimestre ${y}, del kardex (hasta ${esc(psFe(corte))}): ${nf(R.bal.length)} productos · ${nf(R.ing.length)} ingresos · ${nf(R.egr.length)} egresos` + (fLoc(new Date()) < R.fin.slice(0, 10) ? ' · <span class="rojo-t">el trimestre todavía no termina</span>' : "") +
    (dif.length ? ` · <span class="rojo-t">⚠ ${nf(dif.length)} con saldo negativo (revise unidades por caja o falta un mes del kardex)</span>` : "") +
    (sinRs ? ` · <span class="rojo-t">${nf(sinRs)} sin registro sanitario</span> (en «Productos»)` : "") + (sinD.length ? ` · <span class="rojo-t">${nf(sinD.length)} destinos sin RUC o dirección</span> (en «Destinos»)` : "");
  const tabla = (X, cls = "") => `<div class="tabla-wrap ps-wrap"><table class="tabla ps-t ${cls}"><thead>${X.th.map(r => `<tr>${r.map(h => `<th>${esc(h)}</th>`).join("")}</tr>`).join("")}</thead><tbody>${
    X.filas.map(f => { const v = f.v || f; return `<tr${f.tot ? ' class="ps-tot"' : ""}>${v.map((x, i) => `<td${typeof x === "number" ? ' class="der"' : ""}>${typeof x === "number" ? nf(x) : esc(x)}</td>`).join("")}</tr>`; }).join("") || `<tr class="vacia"><td colspan="${X.th[0].length}">Sin datos en este trimestre.</td></tr>`}</tbody></table></div>`;
  const tb = S.ps.tab;
  if (tb === "bal") $("psBox").innerHTML = tabla(T.bal) + (dif.length ? `<h3 class="rojo-t">⚠ Para revisar</h3><ul>${dif.map(b => `<li><b>${esc(b.d)}</b> (${esc(b.c)}): sale saldo negativo (anterior ${nf(b.ant)}, actual ${nf(b.act)}). Revise las unidades por caja o si falta subir un mes del kardex.</li>`).join("")}</ul>` : "");
  else if (tb === "ing") $("psBox").innerHTML = tabla(T.ing);
  else if (tb === "egr") $("psBox").innerHTML = tabla(T.egr);
  else if (tb === "doc") $("psBox").innerHTML = `<p class="muted">Copias que hay que adjuntar al balance, en este orden (el sistema no las imprime: se sacan del archivo de facturas y guías).</p>` + psIndice(R).map(([tt, l]) => `<div class="card" style="padding:10px 14px;margin:8px 0"><b>${esc(tt)}</b> <span class="muted">(${nf(l.length)})</span><div class="ps-docs">${l.map(d => `<span title="${esc(d.f + " · " + d.quien)}">${esc(d.doc)}</span>`).join("") || '<span class="muted">ninguna</span>'}</div></div>`).join("");
  else if (tb === "prod") { const cods = psLista().sort((a, b) => psProd(a).d.localeCompare(psProd(b).d));
    $("psBox").innerHTML = `<p class="muted">Productos que entran al balance (${nf(cods.length)}): los de la lista y los que en el kardex dicen «(PSIC», «CTRL»… <b>Unid. por caja</b>: el kardex está en cajas y el balance va en unidades; si dice «calculado» revíselo. Se guarda al cambiar.</p>
      <div class="filtros" style="margin:6px 0 10px"><label class="filtro">Agregar producto (código) <input id="psAddC" placeholder="ej. 16280" style="width:120px"></label><button class="btn" type="button" id="psAdd">＋ Agregar</button></div>
      <div class="tabla-wrap ps-wrap"><table class="tabla ps-t"><thead><tr><th>Código</th><th>En el kardex</th><th>Descripción para el reporte (genérico (comercial) concentración presentación)</th><th>Registro sanitario</th><th>F.F.</th><th>Unid. por caja</th><th></th></tr></thead><tbody>${cods.map(c => { const p = psProd(c);
        return `<tr data-psc="${esc(c)}"><td>${esc(c)}</td><td><small>${esc(p.n)}</small></td><td><input data-psp="d" value="${esc(p.d)}" style="width:100%;min-width:320px"></td><td><input data-psp="rs" value="${esc(p.rs)}" placeholder="EE-00000" style="width:110px"${p.rs ? "" : ' class="ps-falta"'}></td><td><input data-psp="ff" value="${esc(p.ff)}" style="width:80px"></td><td><input data-psp="f" type="number" min="1" value="${p.f}" style="width:80px">${p.fAuto ? ' <small class="muted">calculado</small>' : ""}</td><td><button type="button" class="ab-x" data-psq title="No es psicotrópico: quitar">✕</button></td></tr>`; }).join("")}</tbody></table></div>`; }
  else if (tb === "dest") { const M = new Map(); for (const l of S.ps.rows.values()) for (const r of l) if (r.de && /^DESCARGO/i.test(r.t)) M.set(r.de, ""); for (const k of Object.keys(S.ps.cfg?.dest || {})) M.set(k, "");
    $("psBox").innerHTML = `<p class="muted">Establecimiento atendido que sale en el Sustento de egresos. Las «FS SOCORRO …» toman por defecto la razón social y el RUC de «Datos del reporte»; cambie las que sean de otra empresa.</p>
      <div class="tabla-wrap ps-wrap"><table class="tabla ps-t"><thead><tr><th>Destino (kardex)</th><th>Establecimiento (razón social)</th><th>RUC</th><th>Dirección</th></tr></thead><tbody>${[...M].sort().map(([de]) => { const d = psDest(de);
        return `<tr data-psd="${esc(de)}"><td><b>${esc(de)}</b></td><td><input data-psx="rs" value="${esc(d.rs)}" style="width:220px"></td><td><input data-psx="ruc" value="${esc(d.ruc)}" style="width:130px"${d.ruc ? "" : ' class="ps-falta"'}></td><td><input data-psx="dir" value="${esc(d.dir)}" style="width:100%;min-width:300px"></td></tr>`; }).join("")}</tbody></table></div>`; }
  else if (tb === "cfg") { const c = S.ps.cfg || {}, F = [["razon", "Razón social"], ["nomCom", "Nombre comercial"], ["ruc", "RUC"], ["dir", "Dirección"], ["dt", "Director técnico (Q.F.)"], ["celDt", "Celular D.T."], ["tel", "Teléfono"], ["correo", "Correo electrónico"], ["rl", "Representante legal"], ["rsGrupo", "Razón social de las sucursales FS SOCORRO (egresos)"],
      ["lema", "Nombre del año (encabezado del reporte)"], ["numRep", "N° de reporte (ej. 003-2026 FSSOCSAC)"], ["para", "A (destinatario)"], ["atencion", "Atención"], ["fechaRep", "Fecha del reporte", "date"]];
    $("psBox").innerHTML = `<p class="muted">Se guardan en la base de datos (no en el código) y salen en el encabezado de los formatos y en el reporte. Se guardan al cambiar.</p><div class="ps-cfg">${F.map(([k, t, ty]) => `<label class="filtro">${esc(t)} <input data-psg="${k}" type="${ty || "text"}" value="${esc(c[k] || "")}"></label>`).join("")}</div>`; }
}
// ENLACE de una sola vez (#psi=…): carga la lista de psicotrópicos, destinos, proveedores y datos del reporte sin escribir nada
async function psDeEnlace() { const m = /#psi=([A-Za-z0-9_-]+)/.exec(location.hash); history.replaceState(null, "", location.pathname + location.search); if (!m) return;
  try { const b = atob(m[1].replace(/-/g, "+").replace(/_/g, "/")), u = Uint8Array.from(b, ch => ch.charCodeAt(0));
    const A = JSON.parse(await new Response(new Blob([u]).stream().pipeThrough(new DecompressionStream("gzip"))).text()), c = S.ps.cfg || {}, o = {};
    o.lista = [...new Set([...(c.lista || []), ...(A.lista || [])])];
    for (const k of ["dest", "prov", "prod"]) if (A[k]) o[k] = A[k];   // merge: lo que ya puso a mano se mantiene si el enlace no lo trae
    for (const [k, v] of Object.entries(A.cfg || {})) if (!c[k]) o[k] = v;
    await setDoc(doc(db, "proy_config", "psico_cfg"), o, { merge: true });
    alert(`✓ Psicotrópicos configurado: ${nf(o.lista.length)} productos, ${nf(Object.keys(A.dest || {}).length)} destinos, ${nf(Object.keys(A.prov || {}).length)} proveedores y los datos del reporte.`);
  } catch (e) { alert("No se pudo cargar la configuración: " + (e.message || e)); } pintarPsi(); }
// guardar ficha / destinos / datos
async function psGuardar(campo, val) { try { await setDoc(doc(db, "proy_config", "psico_cfg"), campo, { merge: true }); toast("✓ Guardado"); } catch (e) { avisar(e); } }
$("psBox").addEventListener("change", e => { const i = e.target, v = i.value.trim();
  if (i.dataset.psp) { const c = i.closest("[data-psc]").dataset.psc; psGuardar({ prod: { [c]: { [i.dataset.psp]: i.dataset.psp === "f" ? Math.max(1, +v || 1) : v } } }); }
  else if (i.dataset.psx) { const de = i.closest("[data-psd]").dataset.psd; psGuardar({ dest: { [de]: { [i.dataset.psx]: v } } }); }
  else if (i.dataset.psg) psGuardar({ [i.dataset.psg]: v }); });
$("psTabs").addEventListener("click", e => { const b = e.target.closest("[data-pst]"); if (b) { S.ps.tab = b.dataset.pst; pintarPsi(); } });
["psAnio", "psTri"].forEach(id => $(id).addEventListener("change", pintarPsi));
$("psRe").addEventListener("click", () => psLeer(+$("psAnio").value, +$("psTri").value, true));
$("psBox").addEventListener("click", e => { if (e.target.closest("#psAdd")) { const c = $("psAddC").value.trim().padStart(5, "0"); if (!S.karProd?.[c]) return toast("Ese código no está en el kardex.");
    psGuardar({ lista: [...new Set([...(S.ps.cfg?.lista || []), c])], quitar: (S.ps.cfg?.quitar || []).filter(x => x !== c) }); }
  const q = e.target.closest("[data-psq]"); if (q) { const c = q.closest("[data-psc]").dataset.psc; if (confirm(`¿Quitar ${psNom(c)} de los psicotrópicos?`)) psGuardar({ lista: (S.ps.cfg?.lista || []).filter(x => x !== c), quitar: [...new Set([...(S.ps.cfg?.quitar || []), c])] }); } });

// EXCEL con colores (xlsx-js-style) e IMPRESIÓN / PDF
async function psXlsxEstilo() { if (window.XLSX?.version && window.XLSX.utils?.book_new && window.__xlsxEstilo) return;
  await new Promise((ok, mal) => { const s = document.createElement("script"); s.src = "https://cdn.jsdelivr.net/npm/xlsx-js-style@1.2.0/dist/xlsx.bundle.js"; s.onload = ok; s.onerror = () => mal(new Error("no se pudo cargar la librería de Excel (revise su internet)")); document.head.appendChild(s); });
  window.__xlsxEstilo = true; }
$("psXls").addEventListener("click", async () => { try { await psXlsxEstilo(); const X = window.XLSX, y = +$("psAnio").value, t = +$("psTri").value, R = psCalc(y, t), T = psTablas(R, y, t), wb = X.utils.book_new();
  const bd = { top: { style: "thin" }, bottom: { style: "thin" }, left: { style: "thin" }, right: { style: "thin" } };
  const st = { tit: { font: { bold: true, sz: 14 }, alignment: { horizontal: "center" } }, sub: { font: { bold: true, sz: 11 }, alignment: { horizontal: "center" } }, lb: { font: { sz: 10 } },
    th: { font: { bold: true, color: { rgb: "FFFFFF" }, sz: 10 }, fill: { fgColor: { rgb: "1E4D7B" } }, alignment: { horizontal: "center", vertical: "center", wrapText: true }, border: bd },
    td: { font: { sz: 10 }, border: bd, alignment: { vertical: "center", wrapText: true } }, tdn: { font: { sz: 10 }, border: bd, alignment: { horizontal: "right" }, numFmt: "#,##0" },
    tot: { font: { bold: true, sz: 10 }, fill: { fgColor: { rgb: "F2DCDB" } }, border: bd }, totn: { font: { bold: true, sz: 10 }, fill: { fgColor: { rgb: "F2DCDB" } }, border: bd, alignment: { horizontal: "right" }, numFmt: "#,##0" } };
  const hoja = (X2, anchos, nombre, merges = []) => { const c = X2.cab, A = [], M = [...merges], n = X2.th[0].length, put = (r, s) => A.push(r.map(v => ({ v: v ?? "", t: typeof v === "number" ? "n" : "s", s })));
    put([c.fmt], st.sub); put([c.tit], st.tit); put([c.sub], st.sub); A.push([]); M.push({ s: { r: 0, c: 0 }, e: { r: 0, c: n - 1 } }, { s: { r: 1, c: 0 }, e: { r: 1, c: n - 1 } }, { s: { r: 2, c: 0 }, e: { r: 2, c: n - 1 } });
    const mid = Math.max(3, Math.floor(n * 0.6)); for (let i = 0; i < 6; i++) { const r = Array(n).fill({ v: "", t: "s" }), iz = c.izq[i], de = c.der[i];
      if (iz) r[0] = { v: `${iz[0]}: ${iz[1] ?? ""}`, t: "s", s: st.lb }; if (de) r[mid] = { v: `${de[0]}: ${de[1] ?? ""}`, t: "s", s: st.lb }; A.push(r); }
    A.push([]); const h0 = A.length; for (const r of X2.th) put(r, st.th);
    for (const f of X2.filas) { const v = f.v || f; A.push(v.map(x => ({ v: x ?? "", t: typeof x === "number" ? "n" : "s", s: f.tot ? (typeof x === "number" ? st.totn : st.tot) : typeof x === "number" ? st.tdn : st.td }))); }
    A.push([], [], []); const c2 = S.ps.cfg || {}; const fr = Array(n).fill({ v: "", t: "s" }); fr[1] = { v: "Q.F. DIRECTOR TÉCNICO — FIRMA Y SELLO — N° DE COLEGIATURA" + (c2.dt ? ` (${c2.dt})` : ""), t: "s", s: st.lb }; fr[mid] = { v: "REPRESENTANTE LEGAL — FIRMA Y NOMBRE COMPLETO — SELLO DE LA EMPRESA" + (c2.rl ? ` (${c2.rl})` : ""), t: "s", s: st.lb }; A.push(fr);
    const ws = X.utils.aoa_to_sheet([]); X.utils.sheet_add_aoa(ws, A); ws["!merges"] = M.map(m => m.h ? { s: { r: h0 + m.s.r, c: m.s.c }, e: { r: h0 + m.e.r, c: m.e.c } } : m); ws["!cols"] = anchos.map(w => ({ wch: w }));
    ws["!pageSetup"] = { orientation: "landscape" }; X.utils.book_append_sheet(wb, ws, nombre); };
  const ca = psCarta(y, t), cfg = S.ps.cfg || {}, cr = [[ca.lema ? `"${ca.lema}"` : ""], [], [`REPORTE N° ${ca.num}`], [], ["A", `: ${ca.a}`], ["ASUNTO", `: ${ca.asunto}`], ["", `  ${ca.asunto2}`], ["ATENCIÓN", `: ${ca.at}`], ["FECHA", `: ${ca.fecha}`], [], [ca.cuerpo], [], ["Esperando su atención al presente me suscribo a Ud."], [], [], [], ["Q.F. DIRECTOR TÉCNICO", "", "REPRESENTANTE LEGAL"], [cfg.dt || "", "", cfg.rl || ""], ["FIRMA Y SELLO · N° DE COLEGIATURA", "", "FIRMA Y NOMBRE COMPLETO · SELLO DE LA EMPRESA"]];
  const wc = X.utils.aoa_to_sheet(cr.map((r, i) => r.map(v => ({ v, t: "s", s: { font: { bold: i < 3 || (i >= 4 && i <= 8 && r.indexOf(v) === 0) || i === 16, sz: 11 }, alignment: { wrapText: i === 10, vertical: "top", horizontal: i < 3 ? "center" : "left" } } }))));
  wc["!merges"] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 2 } }, { s: { r: 2, c: 0 }, e: { r: 2, c: 2 } }, { s: { r: 10, c: 0 }, e: { r: 10, c: 2 } }]; wc["!cols"] = [{ wch: 34 }, { wch: 46 }, { wch: 44 }]; wc["!rows"] = cr.map((_, i) => i === 10 ? { hpt: 80 } : {});
  X.utils.book_append_sheet(wb, wc, "Reporte");
  hoja(T.bal, [5, 58, 14, 11, 9, 11, 9, 13], "Cuadro de Balance", [{ h: 1, s: { r: 0, c: 3 }, e: { r: 0, c: 4 } }, { h: 1, s: { r: 0, c: 5 }, e: { r: 0, c: 6 } }, ...[0, 1, 2, 7].map(c => ({ h: 1, s: { r: 0, c }, e: { r: 1, c } }))]);
  hoja(T.ing, [11, 52, 13, 9, 13, 10, 24, 14, 15], "Sustento de Ingresos"); hoja(T.egr, [11, 50, 13, 9, 13, 10, 24, 14, 36, 14], "Sustento de Egresos");
  const ix = [[{ v: `Copias que se adjuntan — ${PS_ROM[t]} trimestre ${y}`, t: "s", s: st.tit }], []]; for (const [tt, l] of psIndice(R)) { ix.push([{ v: `${tt} (${l.length})`, t: "s", s: st.sub }]); ix.push(["N°", "Documento", "Fecha", "Proveedor / destino"].map(v => ({ v, t: "s", s: st.th }))); l.forEach((d, i) => ix.push([i + 1, d.doc, d.f, d.quien].map(v => ({ v, t: typeof v === "number" ? "n" : "s", s: st.td })))); ix.push([]); }
  const wi = X.utils.aoa_to_sheet(ix); wi["!cols"] = [{ wch: 6 }, { wch: 18 }, { wch: 12 }, { wch: 40 }]; X.utils.book_append_sheet(wb, wi, "Índice de documentos");
  X.writeFile(wb, `Balance_psicotropicos_${PS_ROM[t]}_trimestre_${y}.xlsx`); } catch (e) { toast(e.message || String(e)); } });

$("psPdf").addEventListener("click", () => { const y = +$("psAnio").value, t = +$("psTri").value, R = psCalc(y, t), T = psTablas(R, y, t), ca = psCarta(y, t), c = S.ps.cfg || {};
  const w = window.open("", "_blank"); if (!w) return toast("El navegador bloqueó la ventana: permita las ventanas emergentes.");
  const firmas = `<div class="firmas"><div><div class="ln"></div>Q.F. DIRECTOR TÉCNICO<br>FIRMA Y SELLO<br>N° DE COLEGIATURA</div><div><div class="ln"></div>REPRESENTANTE LEGAL<br>FIRMA Y NOMBRE COMPLETO<br>SELLO DE LA EMPRESA</div></div>`;
  const cab = h => `<div class="cab"><div class="fmt">${esc(h.fmt)}</div><div class="tit">${esc(h.tit)}</div><div class="fmt">${esc(h.sub)}</div></div><div class="dat"><div>${h.izq.map(([a, b]) => `<div>${esc(a)}: ${esc(b ?? "")}</div>`).join("")}</div><div>${h.der.map(([a, b]) => `<div>${esc(a)}: ${esc(b ?? "")}</div>`).join("")}</div></div>`;
  const tab = (X2, extra = "") => `<section class="h">${cab(X2.cab)}<table${extra}><thead>${X2.th.map((r, ri) => `<tr>${r.map((h, i) => X2 === T.bal ? (ri === 0 ? (i === 4 || i === 6 ? "" : `<th${i === 3 || i === 5 ? ' colspan="2"' : ' rowspan="2"'}>${esc(h)}</th>`) : (h ? `<th>${esc(h)}</th>` : "")) : `<th>${esc(h)}</th>`).join("")}</tr>`).join("")}</thead><tbody>${
    X2.filas.map(f => { const v = f.v || f; return `<tr${f.tot ? ' class="tot"' : ""}>${v.map(x => `<td${typeof x === "number" ? ' class="n"' : ""}>${typeof x === "number" ? x.toLocaleString("es-PE") : esc(x)}</td>`).join("")}</tr>`; }).join("")}</tbody></table>${firmas}</section>`;
  const ix = psIndice(R).map(([tt, l]) => `<h3>${esc(tt)} (${l.length})</h3><div class="docs">${l.map(d => `<span>${esc(d.doc)}</span>`).join("") || "—"}</div>`).join("");
  w.document.write(`<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Balance de psicotrópicos ${PS_ROM[t]} trimestre ${y}</title><style>
    body{font-family:Arial,Helvetica,sans-serif;font-size:11px;color:#000;margin:0} section{page-break-after:always;padding:8mm} section:last-child{page-break-after:auto}
    @page{size:A4 landscape;margin:8mm} @page carta{size:A4 portrait;margin:20mm} .carta{page:carta;font-size:13px;line-height:1.6;padding:10mm 14mm}
    .carta .lema{text-align:center;font-weight:bold;margin:30px 0} .carta .num{font-weight:bold;text-decoration:underline} .carta table{width:auto} .carta table td{border:0;padding:2px 8px 2px 0;vertical-align:top} .carta hr{margin:18px 0;border:0;border-top:1.5px solid #000}
    .cab{text-align:center;margin-bottom:6px} .cab .tit{font-size:15px;font-weight:bold} .cab .fmt{font-size:11px} .dat{display:flex;justify-content:space-between;margin:8px 0 10px;font-size:10.5px;line-height:1.5}
    table{border-collapse:collapse;width:100%} th,td{border:1px solid #444;padding:3px 5px} th{background:#e6ecf3;font-size:10px} td.n{text-align:right} tr.tot td{background:#f2dcdb;font-weight:bold}
    .firmas{display:flex;justify-content:space-around;margin-top:60px;text-align:center;font-size:10.5px} .firmas .ln{border-top:1px solid #000;width:230px;margin:0 auto 4px}
    .docs{display:flex;flex-wrap:wrap;gap:4px 14px;margin-bottom:10px} h3{margin:12px 0 4px;font-size:13px} .noimp{position:fixed;top:8px;right:8px} @media print{.noimp{display:none}}
  </style></head><body><button class="noimp" onclick="print()">🖨 Imprimir / guardar PDF</button>
  <section class="carta"><div class="lema">${ca.lema ? `"${esc(ca.lema)}"` : ""}</div><p class="num">REPORTE N°${esc(ca.num)}</p><table><tr><td><b>A</b></td><td>: ${esc(ca.a)}</td></tr><tr><td><b>ASUNTO:</b></td><td>: ${esc(ca.asunto)}<br>${esc(ca.asunto2)}</td></tr><tr><td><b>ATENCIÓN</b></td><td>: ${esc(ca.at)}</td></tr><tr><td><b>FECHA</b></td><td>: ${esc(ca.fecha)}</td></tr></table><hr>
    <p>${esc(ca.cuerpo)}</p><p>Esperando su atención al presente me suscribo a Ud.</p>${firmas}</section>
  ${tab(T.bal)}${tab(T.ing)}${tab(T.egr)}<section class="h"><div class="cab"><div class="tit">ÍNDICE DE COPIAS QUE SE ADJUNTAN</div><div class="fmt">${PS_ROM[t]} TRIMESTRE ${y} · ${esc(c.nomCom || c.razon || "")}</div></div>${ix}</section>
  </body></html>`); w.document.close(); });

// ═════════ PLANTILLA DE ENVÍO → CUADRO «TIENE / ENVIAR» ═════════
// Plantilla «Productos por Laboratorio / sugeridos por espacio»: una fila por producto (nombre) con «Stk-E» y la cantidad a enviar por sucursal.
// Se busca el producto en el kardex por su nombre y se arma el cuadro: por producto, una fila «Tiene» (stock de cada sucursal en el kardex)
// y otra «Enviar» (lo de la plantilla); en rojo, donde la sucursal está en cero y se le envía.
const PL_SUC = [["REAL", "ALMACEN PRINCIPAL", "Real"], ["TUPAC", "ALMACEN TUPAC", "Tupac"], ["ORTEGA", "ALMACEN ORTEGA", "Ortega"], ["SUMAR", "ALMACEN SUMAR", "Sumar"], ["MODELO|MERCADO", "ALMACEN MERCADO", "Mercado"],
  ["HUANCAS", "ALMACEN HUANCAS", "Huancas"], ["HEROES", "ALMACEN HEROES", "Heroes"], ["TAMBO", "ALMACEN MCDO.TAMBO", "Mcdo. tambo"], ["PARRA", "ALMACEN PARRA", "Parra"], ["PIO ?PATA", "ALMACEN PIOPATA", "Piopata"],
  ["PUNO", "ALMACEN SUCURSAL", "Puno"], ["CONCE", "ALMACEN CONCEPCION", "Conce"], ["ANDALUZ", "ALMACEN ANDALUZ", "Andaluz"], ["LIBERTAD", "ALMACEN LIBERTAD", "Libertad"]];
async function plLeer(a) { await psXlsxEstilo(); const X = window.XLSX, wb = X.read(await a.arrayBuffer()), f = X.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: "", raw: true });
  const hi = f.findIndex(r => /^PRODUCTO$/i.test(String(r[0]).trim()) && r.some(v => /STK/i.test(String(v)))); if (hi < 0) throw new Error("no se encontró la fila de títulos (Producto, Stk-E, REAL, PUNO…)");
  const H = f[hi].map(v => norm(String(v)).trim()), cS = H.findIndex(h => /STK/.test(h)), cols = PL_SUC.map(([re, alm, t]) => ({ alm, t, i: H.findIndex(h => new RegExp(`^(${re})`).test(h)) }));
  const out = []; let lab = "";
  for (const r of f.slice(hi + 1)) { const a0 = String(r[0] ?? "").trim(); if (!a0) continue;
    if (/^LABORATORIO\s*:/i.test(a0)) { lab = String(r[1] || a0.replace(/^Laboratorio\s*:\s*/i, "")).trim(); continue; }
    const env = {}; let tot = 0; for (const c of cols) if (c.i >= 0) { const q = +r[c.i] || 0; if (q > 0) { env[c.alm] = q; tot += q; } }
    out.push({ n: a0, lab, stk: +r[cS] || 0, env, tot }); }
  return { filas: out, cols }; }
async function plPonerFijas(fij) { toast("Poniendo las cantidades fijas…");
  try { const w = await vnsFrame(); for (let i = 0; i < 120 && !w.prepAtencion; i++) await new Promise(r => setTimeout(r, 500)); await w.prepAtencion?.();
    let ok = 0; for (let i = 0; i < 60; i++) { fij[0].prev0 = w.cantFija?.(fij[0].alm, fij[0].c) ?? null; if (w.ponerCantFija?.(fij[0].alm, fij[0].c, fij[0].q)) { ok = 1; break; } await new Promise(r => setTimeout(r, 500)); }
    if (!ok) throw new Error("todavía se están leyendo los criterios de atención; intente en unos segundos");
    // lo que había antes en cada casilla, para poder quitarlo después («↩ Quitar del Kardex»)
    const prev = fij.map(f => [f.alm, f.c, f.q, f === fij[0] ? f.prev0 ?? null : w.cantFija?.(f.alm, f.c) ?? null]);
    for (const f of fij.slice(1)) w.ponerCantFija(f.alm, f.c, f.q);
    await setDoc(doc(db, "proy_config", "plantilla_fijas"), { l: JSON.stringify(prev), fecha: new Date().toISOString(), por: S.perfil?.nombre || S.perfil?.usuario || "" });
    toast(`✋ Cantidad fija puesta en ${nf(fij.length)} casillas · se está publicando a las sucursales…`);
    excelHojas([["Cantidades fijas", fij.map(f => ({ "Código": f.c, Producto: f.n, Sucursal: corto(f.alm), "Cantidad fija": f.q }))]], "cantidades_fijas_puestas");
  } catch (e) { toast("No se pusieron las cantidades fijas: " + (e.message || e)); } }
// QUITAR del Kardex lo que puso la última plantilla: cada casilla vuelve a lo que tenía antes (o a calcularse sola)
$("plQuitar").addEventListener("click", async () => { try { const d = await getDoc(doc(db, "proy_config", "plantilla_fijas")), l = d.exists() ? JSON.parse(d.data().l || "[]") : [];
  if (!l.length) return toast("No hay cantidades fijas puestas desde la plantilla.");
  if (!confirm(`¿Quitar del Kardex las ${nf(l.length)} cantidades fijas que puso la plantilla el ${new Date(d.data().fecha).toLocaleString("es-PE")}?\n\nCada casilla vuelve a como estaba antes.`)) return;
  toast("Quitando las cantidades fijas…"); const w = await vnsFrame(); for (let i = 0; i < 120 && !w.prepAtencion; i++) await new Promise(r => setTimeout(r, 500)); await w.prepAtencion?.();
  let ok = 0; for (let i = 0; i < 60; i++) { if (w.ponerCantFija?.(l[0][0], l[0][1], l[0][3])) { ok = 1; break; } await new Promise(r => setTimeout(r, 500)); }
  if (!ok) throw new Error("todavía se están leyendo los criterios de atención; intente en unos segundos");
  for (const [alm, c, , pv] of l.slice(1)) w.ponerCantFija(alm, c, pv);
  await deleteDoc(doc(db, "proy_config", "plantilla_fijas")); toast(`↩ Se quitaron ${nf(l.length)} cantidades fijas · se está publicando a las sucursales…`);
} catch (e) { toast("No se pudo quitar: " + (e.message || e)); } });
// el producto del kardex con ese nombre (exacto; si no, el que empieza igual dentro del mismo laboratorio)
function plCodigo(n, lab) { const k = norm(n).replace(/\s+/g, " ").trim(), P = S.karProd || {};
  if (!S.plIdx) { S.plIdx = new Map(); for (const [c, v] of Object.entries(P)) { const z = norm(v?.[0] || "").replace(/\s+/g, " ").trim(); if (z && !S.plIdx.has(z)) S.plIdx.set(z, c); } }
  if (S.plIdx.has(k)) return S.plIdx.get(k);
  const cand = [...S.plIdx].filter(([z]) => z.startsWith(k.slice(0, 22)) || k.startsWith(z.slice(0, 22))); return cand.length === 1 ? cand[0][1] : ""; }
$("plTF").addEventListener("change", async e => { const a = e.target.files[0]; e.target.value = ""; if (!a) return;
  try { if (!S.karProd || !S.karStock) throw new Error("todavía se está leyendo el kardex: espere unos segundos e intente otra vez"); S.plIdx = null; escucharLot();
    const { filas } = await plLeer(a), X = window.XLSX, lv = c => (S.lot?.filas || []).filter(x => x[0] === c && x[4] && (+x[5] || 0) + (+x[6] || 0) > 0).map(x => x[4]).sort()[0] || "";
    const l = filas.filter(x => x.tot > 0); if (!l.length) throw new Error("la plantilla no tiene cantidades a enviar");
    const bd = { top: { style: "thin", color: { rgb: "999999" } }, bottom: { style: "thin", color: { rgb: "999999" } }, left: { style: "thin", color: { rgb: "999999" } }, right: { style: "thin", color: { rgb: "999999" } } };
    const S0 = { font: { sz: 10 }, border: bd, alignment: { vertical: "center" } }, N0 = { ...S0, alignment: { horizontal: "center", vertical: "center" } };
    const th = { font: { bold: true, color: { rgb: "FFFFFF" }, sz: 10 }, fill: { fgColor: { rgb: "1E4D7B" } }, border: bd, alignment: { horizontal: "center", vertical: "center", wrapText: true } };
    const rojo = { ...N0, font: { sz: 10, bold: true, color: { rgb: "FFFFFF" } }, fill: { fgColor: { rgb: "E02020" } } }, env = { ...N0, font: { sz: 10, bold: true }, fill: { fgColor: { rgb: "E8F0FB" } } };
    const amb = { ...N0, font: { sz: 10, bold: true, color: { rgb: "A61B1B" } }, fill: { fgColor: { rgb: "FDE2E2" } } };
    const cab = ["Código", "Producto", "Laboratorio", "Vencimiento", "Stock droguería", "", ...PL_SUC.map(s => s[2]), "Total"], A = [cab.map(v => ({ v, t: "s", s: th }))], M = []; let sinC = 0, falta = 0;
    for (const x of l) { const c = plCodigo(x.n, x.lab); if (!c) sinC++; const dr = c ? Math.round((+(S.karStock?.[c]?.["DROGUERIA FS"]?.[0]) || 0) * 10) / 10 : x.stk, v = c ? lv(c) : "";
      const r0 = A.length, noAlc = x.tot > dr + 1e-9; if (noAlc) falta++;
      const tiene = PL_SUC.map(([, alm]) => { const st = c ? Math.round((+(S.karStock?.[c]?.[alm]?.[0]) || 0) * 10) / 10 : ""; return { v: st === "" ? "?" : st, t: st === "" ? "s" : "n", s: (st === "" || st <= 0) && x.env[alm] ? rojo : N0 }; });
      A.push([{ v: c || "¿?", t: "s", s: { ...S0, font: { sz: 10, bold: true, color: { rgb: c ? "000000" : "A61B1B" } } } }, { v: x.n, t: "s", s: { ...S0, font: { sz: 10, bold: true } } }, { v: x.lab, t: "s", s: S0 },
        { v: v ? v.split("-").reverse().join("/") : "", t: "s", s: N0 }, { v: dr, t: "n", s: noAlc ? amb : N0 }, { v: "Tiene", t: "s", s: { ...S0, font: { sz: 10, bold: true } } }, ...tiene,
        { v: PL_SUC.reduce((s, [, alm]) => s + (c ? +(S.karStock?.[c]?.[alm]?.[0]) || 0 : 0), 0), t: "n", s: N0 }]);
      A.push([..."     ".split("").map(() => ({ v: "", t: "s", s: S0 })), { v: "Enviar", t: "s", s: { ...S0, font: { sz: 10, bold: true, color: { rgb: "1E4D7B" } } } },
        ...PL_SUC.map(([, alm]) => x.env[alm] ? { v: x.env[alm], t: "n", s: env } : { v: "", t: "s", s: N0 }), { v: x.tot, t: "n", s: noAlc ? amb : env }]);
      for (let k = 0; k < 5; k++) M.push({ s: { r: r0, c: k }, e: { r: r0 + 1, c: k } }); }
    const ws = X.utils.aoa_to_sheet([]); X.utils.sheet_add_aoa(ws, A); ws["!merges"] = M; ws["!cols"] = [{ wch: 8 }, { wch: 38 }, { wch: 22 }, { wch: 12 }, { wch: 10 }, { wch: 7 }, ...PL_SUC.map(() => ({ wch: 8 })), { wch: 7 }];
    ws["!freeze"] = { xSplit: 6, ySplit: 1 }; ws["!views"] = [{ state: "frozen", xSplit: 6, ySplit: 1 }];
    const wb = X.utils.book_new(); X.utils.book_append_sheet(wb, ws, "Tiene y Enviar");
    const ley = [["Cómo leer el cuadro"], ["Tiene: stock de cada sucursal según el kardex (última subida)."], ["Enviar: lo que dice la plantilla."], ["Rojo: la sucursal está en cero (o no se encontró) y se le envía."], ["Stock droguería en rosado: lo que se envía en total es más de lo que hay en droguería."], ["Código «¿?»: no se encontró el producto en el kardex por su nombre (revise el nombre)."]];
    const wl = X.utils.aoa_to_sheet(ley.map((r, i) => r.map(v => ({ v, t: "s", s: { font: { bold: i === 0, sz: 11 } } })))); wl["!cols"] = [{ wch: 90 }]; X.utils.book_append_sheet(wb, wl, "Leyenda");
    X.writeFile(wb, `Tiene_y_enviar_${hoyISO()}.xlsx`);
    toast(`✓ Cuadro de ${nf(l.length)} productos` + (sinC ? ` · ${nf(sinC)} sin encontrar en el kardex («¿?»)` : "") + (falta ? ` · ${nf(falta)} donde droguería no alcanza` : ""));
    // CANTIDAD FIJA en el Kardex (✋): en cero → lo indicado; con menos → lo que falta; con lo indicado o más → no se pone
    const fij = []; for (const x of l) { const c = plCodigo(x.n, x.lab); if (!c) continue;
      for (const [alm, q] of Object.entries(x.env)) { const st = Math.max(0, Math.floor((+(S.karStock?.[c]?.[alm]?.[0]) || 0) + 1e-9)), fal = Math.round(q - st); if (fal > 0) fij.push({ c, n: x.n, alm, q: fal }); } }
    if (!fij.length) return toast("Todas las sucursales ya tienen lo indicado: no hay cantidades fijas que poner.");
    if (!confirm(`¿Poner CANTIDAD FIJA (✋) en el Kardex?\n\n${nf(fij.length)} casillas en ${nf(new Set(fij.map(f => f.c)).size)} productos (${nf(fij.reduce((s, f) => s + f.q, 0))} unidades):\n• en cero → lo indicado en la plantilla\n• con menos → lo que le falta\n• con lo indicado o más → no se pone\n\nLas sucursales lo verán en su atención y Daniel lo usa.`)) return;
    await plPonerFijas(fij);
  } catch (x) { toast(`«${a.name}»: ${x.message || x}`); } });

// ═════════ ÚLTIMOS INGRESOS DE UNA LISTA ═════════
// Excel con códigos en la 1.ª columna → cuándo llegó cada producto a droguería: el último ingreso por compra del kardex guardado
// (fecha, cantidad, proveedor, documento) y los ingresos de los últimos 90 días; el resto de columnas del Excel se copian tal cual.
$("uiTF").addEventListener("change", async e => { const a = e.target.files[0]; e.target.value = ""; if (!a) return;
  try { await psXlsxEstilo(); const X = window.XLSX, wb = X.read(await a.arrayBuffer()), f = X.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: "", raw: false });
    const filas = f.filter(r => /^\d{3,6}$/.test(String(r[0]).trim())); if (!filas.length) throw new Error("no se encontraron códigos en la primera columna");
    toast(`Leyendo las compras del kardex para ${nf(filas.length)} productos…`);
    const fr = $("fichaFrame"); if (!fr.src) fr.src = "proyeccion.html?solo=ficha&v=" + VERSION_PROY;
    let w = null; for (let i = 0; i < 240 && !w?.kardexCompras; i++) { try { w = fr.contentWindow; } catch {} if (!w?.kardexCompras) await new Promise(r => setTimeout(r, 500)); }
    if (!w?.kardexCompras) throw new Error("no se pudo leer el kardex; intente en unos segundos");
    const cods = new Set(filas.map(r => String(r[0]).trim())), r = await w.kardexCompras("", ""), m = new Map();
    for (const c of r.compras) if (cods.has(String(c.cod))) (m.get(String(c.cod)) || m.set(String(c.cod), []).get(String(c.cod))).push(c);
    const d90 = fLoc(new Date(Date.now() - 90 * 864e5)).slice(0, 10), fd = s => String(s).slice(0, 10).split("-").reverse().join("/"), q = c => Math.round(((+c.iE || 0) + (+c.iM || 0) / Math.max(1, +(S.karProd?.[c.cod]?.[1]) || 1)) * 10) / 10;
    const cab = ["Código", "Producto", "Laboratorio", "Cantidad (su lista)", "Último ingreso", "Días desde que llegó", "Cantidad que ingresó", "Proveedor", "Documento", "Almacén", "Ingresos últimos 90 días", "Stock droguería hoy"];
    const bd = { top: { style: "thin", color: { rgb: "BBBBBB" } }, bottom: { style: "thin", color: { rgb: "BBBBBB" } }, left: { style: "thin", color: { rgb: "BBBBBB" } }, right: { style: "thin", color: { rgb: "BBBBBB" } } };
    const th = { font: { bold: true, color: { rgb: "FFFFFF" } }, fill: { fgColor: { rgb: "1E4D7B" } }, border: bd, alignment: { horizontal: "center", vertical: "center", wrapText: true } }, td = { border: bd }, sin = { border: bd, font: { color: { rgb: "A61B1B" }, bold: true } };
    const A = [cab.map(v => ({ v, t: "s", s: th }))]; let nSin = 0;
    for (const x of filas) { const c = String(x[0]).trim(), l = (m.get(c) || []).sort((p, s) => String(s.fecha).localeCompare(String(p.fecha))), u = l[0];
      if (!u) nSin++; const dias = u ? Math.round((Date.now() - new Date(String(u.fecha).slice(0, 10) + "T12:00:00")) / 864e5) : "";
      const v = [c, x[1] || S.karProd?.[c]?.[0] || "", x[2] || "", x[3] === "" ? "" : +x[3] || x[3], u ? fd(u.fecha) : "sin compras en el kardex", dias, u ? q(u) : "", u ? u.cli || "" : "", u ? `${u.tipo || ""} ${u.doc || ""}`.trim() : "", u ? corto(u.alm || "") || u.alm || "" : "",
        l.filter(z => String(z.fecha).slice(0, 10) >= d90).map(z => `${fd(z.fecha)}: ${nf(q(z))}`).join(" · "), Math.round((+(S.karStock?.[c]?.["DROGUERIA FS"]?.[0]) || 0) * 10) / 10];
      A.push(v.map((y, k) => ({ v: y, t: typeof y === "number" ? "n" : "s", s: k === 4 && !u ? sin : td }))); }
    const ws = X.utils.aoa_to_sheet([]); X.utils.sheet_add_aoa(ws, A); ws["!cols"] = [{ wch: 8 }, { wch: 36 }, { wch: 24 }, { wch: 10 }, { wch: 13 }, { wch: 10 }, { wch: 10 }, { wch: 30 }, { wch: 24 }, { wch: 12 }, { wch: 40 }, { wch: 10 }];
    const wo = X.utils.book_new(); X.utils.book_append_sheet(wo, ws, "Últimos ingresos"); X.writeFile(wo, `ultimos_ingresos_${hoyISO()}.xlsx`);
    toast(`✓ ${nf(filas.length)} productos` + (nSin ? ` · ${nf(nSin)} sin compras en el kardex guardado` : ""));
  } catch (x) { toast(`«${a.name}»: ${x.message || x}`); } });

// ═════════ 🧠 CORRIDA DIARIA: Daniel aprende de los quiebres ═════════
// Después de subir el kardex del día: por sucursal, los productos que vendieron en los últimos 30 días y hoy están en 0 quedan anotados con la
// fecha del kardex (proy_config/apr_<SUC>: código → fechas). En la atención, si se quedó sin stock APR_MIN días o más en el último mes, se le
// dan más días de seguridad (7, o 15 desde 4 días). Solo sube: lo que sobra no se baja (la demanda puede subir de golpe).
const APR_MIN = 2;
async function aprLeer(f, hasta) { const m = new Map(); try { const d = await getDoc(doc(db, "proy_config", "apr_" + dabK(f))); if (!d.exists()) return m;
  const l = JSON.parse(d.data().d || "{}"), h0 = new Date(String(hasta).slice(0, 10) + "T12:00:00"); h0.setDate(h0.getDate() - 30); const d30 = fLoc(h0).slice(0, 10);
  for (const [c, fs] of Object.entries(l)) { const k = fs.filter(x => x > d30 && x <= String(hasta).slice(0, 10)).length; if (k) m.set(c, k); } } catch (e) { console.warn("aprendido", e); } return m; }
window.corridaDiaria = async () => {
  if (S.corrida) return toast("La corrida ya está en marcha…"); S.corrida = true;
  try { toast("🧠 Corrida diaria: leyendo el kardex…"); const fr = $("fichaFrame"); if (!fr.src) fr.src = "proyeccion.html?solo=ficha&v=" + VERSION_PROY;
    let w = null, o = null; for (let i = 0; i < 240 && !o; i++) { try { w = fr.contentWindow; o = w?.planDatos?.(); } catch {} if (!o) await new Promise(r => setTimeout(r, 500)); }
    if (!o || !w?.ventaDesde) throw new Error("no se pudo leer el historial de ventas");
    for (let i = 0; i < 60 && !S.karStock; i++) await new Promise(r => setTimeout(r, 500));
    const hasta = String(o.dias?.hasta || hoyISO()).slice(0, 10), dd = new Date(hasta + "T12:00:00"); dd.setDate(dd.getDate() - 29); const desde = fLoc(dd).slice(0, 10);
    const d60 = new Date(hasta + "T12:00:00"); d60.setDate(d60.getDate() - 60); const lim = fLoc(d60).slice(0, 10);
    const sucs = FARMACIAS.filter(f => /^ALMACEN /.test(f)), res = [];
    for (const f of sucs) { toast(`🧠 Corrida diaria: ${corto(f)}…`); await new Promise(r => setTimeout(r, 0));
      const ref = doc(db, "proy_config", "apr_" + dabK(f)), d = await getDoc(ref), l = d.exists() ? JSON.parse(d.data().d || "{}") : {}; let hoy = 0;
      for (const p of o.p) { let v = null; try { v = w.ventaDesde(p.c, f, desde); } catch {} if (!(v?.q > 0)) continue;
        if ((+(S.karStock?.[p.c]?.[f]?.[0]) || 0) > 0.01) continue;
        const fs = l[p.c] || (l[p.c] = []); if (!fs.includes(hasta)) fs.push(hasta); hoy++; }
      for (const c of Object.keys(l)) { l[c] = l[c].filter(x => x > lim).sort(); if (!l[c].length) delete l[c]; }
      const rep2 = Object.values(l).filter(fs => fs.filter(x => x > desde).length >= APR_MIN).length;
      await setDoc(ref, { d: JSON.stringify(l), ult: hasta, por: S.perfil?.nombre || S.perfil?.usuario || "", fecha: new Date().toISOString() });
      res.push(`${corto(f)}: ${nf(hoy)} sin stock hoy · ${nf(rep2)} repetidos en el mes`); }
    alert(`🧠 Corrida diaria del kardex al ${hasta.split("-").reverse().join("/")}\n\n${res.join("\n")}\n\nEn la próxima atención, a los que se quedaron sin stock ${APR_MIN} días o más en el último mes se les dan más días de seguridad (solo sube, nunca baja). Si se corre dos veces con el mismo kardex, no se cuenta doble.`);
  } catch (e) { toast("Corrida diaria: " + (e.message || e)); } finally { S.corrida = false; } };

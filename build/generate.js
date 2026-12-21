#!/usr/bin/env node
/*
 * Static landing-page generator for hectareometro.com (bilingual: es / en)
 *
 * Generates SEO landing pages for the quantity/comparison queries that already
 * receive impressions in Google Search Console. Spanish pages live at the root
 * (/400-hectareas/); English pages live under /en/ (/en/400-hectares/). Each
 * page reuses the existing app (map preloaded with PRESET_HECTAREAS) plus
 * tailored title/H1/intro/JSON-LD, hreflang alternates and a language switcher.
 *
 * Usage:  node build/generate.js
 * Output: <slug>/index.html and en/<slug>/index.html for every page, the
 *         sitemap.xml and the build/pages.json manifest.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const TEMPLATE = fs.readFileSync(path.join(__dirname, 'template.html'), 'utf8');
const TEMPLATE_LITROS = fs.readFileSync(path.join(__dirname, 'template-litros.html'), 'utf8');
const TEMPLATE_KILOS = fs.readFileSync(path.join(__dirname, 'template-kilos.html'), 'utf8');
const TEMPLATE_DISTANCIAS = fs.readFileSync(path.join(__dirname, 'template-distancias.html'), 'utf8');
const TEMPLATE_DINERO = fs.readFileSync(path.join(__dirname, 'template-dinero.html'), 'utf8');
const BASE_URL = 'https://hectareometro.com';
const FOOTBALL_FIELD_M2 = 7140;
const ACRES_PER_HECTARE = 2.47105;

// The liters/kilos tools' data and pure builders live with the runtime JS so
// the numbers exist only once.
const litersLib = require('../js/liters.js');
const litersData = require('../js/liters-data.js');
const kilosLib = require('../js/kilos.js');
const kilosData = require('../js/kilos-data.js');
const moneyLib = require('../js/money.js');
const moneyData = require('../js/money-data.js');
const areaData = require('../js/area-converter-data.js');

const LANGS = ['es', 'en'];
// Round figures plus the ones the press actually uses when reporting wildfires
// and land deals. Every quantity added here needs a COMPARISONS entry in both
// languages; everything else (pages, sitemap, chips, hreflang) follows.
// 2-50 and 200 ha were added on 2026-11-11: Search Console showed 300-1.800
// impressions each for «cuánto son N hectáreas / how big is N hectares» with no
// landing (position 9-10, against 4-6 for the amounts that have one), and they
// are among the most typed amounts in the tool (GA4 tool_used).
const QUANTITIES = [
  1, 2, 3, 4, 5, 10, 20, 30, 50, 100, 200, 300, 400, 500, 1000, 2000, 3000, 4000, 5000,
  10000, 15000, 20000, 30000, 50000, 100000, 200000,
];
const KEYS = [...QUANTITIES, 'comparison'];
// Liters landings: round mid-range figures plus the Olympic pool (2.5M L),
// the headline figure of the family (same round+headline mix as QUANTITIES).
const LITER_QUANTITIES = [100, 500, 1000, 5000, 10000, 100000, 1000000, 2500000];
// Kilos landings: round figures plus the fully loaded 40-tonne truck as the
// headline figure.
const KILO_QUANTITIES = [100, 500, 1000, 5000, 10000, 40000, 100000, 1000000];
// Money landings: the round amounts the press uses. Each language has its own
// currency (es → euros, en → dollars), so the slugs are spelled out per
// language and paired as hreflang alternates by amount.
const MONEY_QUANTITIES = [
  { m: 1e5, es: '100000-euros', en: '100000-dollars' },
  { m: 1e6, es: 'un-millon-de-euros', en: 'one-million-dollars' },
  { m: 1e8, es: 'cien-millones-de-euros', en: '100-million-dollars' },
  { m: 1e9, es: 'mil-millones-de-euros', en: 'one-billion-dollars' },
  { m: 1e12, es: 'un-billon-de-euros', en: 'one-trillion-dollars' },
];

// ---- helpers -------------------------------------------------------------

function localeFor(lang) {
  return lang === 'en' ? 'en-GB' : 'es-ES';
}

function fmt(value, decimals = 0, lang = 'es') {
  return value.toLocaleString(localeFor(lang), {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

function fields(ha, lang) {
  const f = (ha * 10000) / FOOTBALL_FIELD_M2;
  return f < 10 ? fmt(f, 1, lang) : fmt(Math.round(f), 0, lang);
}

function acres(ha, lang) {
  const a = ha * ACRES_PER_HECTARE;
  return a < 10 ? fmt(a, 2, lang) : fmt(Math.round(a), 0, lang);
}

function escapeHtml(s) {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// ---- article dates -------------------------------------------------------

const MONTHS = {
  es: ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'],
  en: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
};

// "2026-07-21" -> "21 de julio de 2026" (es) / "21 July 2026" (en). Parsed by
// components (no Date/timezone shifting).
function formatArticleDate(dateStr, lang) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const month = MONTHS[lang][m - 1];
  return lang === 'es' ? `${d} de ${month} de ${y}` : `${d} ${month} ${y}`;
}

// Byline shown under the H1 of editorial articles: publish date, plus the
// update date when the article was modified later.
function articleDateHtml(page) {
  if (!page.published) return '';
  const lang = page.lang;
  const label = lang === 'es' ? 'Publicado el' : 'Published on';
  let html = `<p class="article-date">${label} <time datetime="${page.published}">${formatArticleDate(page.published, lang)}</time>`;
  if (page.modified && page.modified !== page.published) {
    const upd = lang === 'es' ? ' · actualizado el' : ' · updated on';
    html += `${upd} <time datetime="${page.modified}">${formatArticleDate(page.modified, lang)}</time>`;
  }
  return html + '</p>';
}

// Newest-first: sort a list of article objects by publish date descending
// (stable: articles sharing a date keep their list order).
function byNewest(articles) {
  return articles
    .map((a, i) => [a, i])
    .sort((x, y) => (y[0].published || '').localeCompare(x[0].published || '') || x[1] - y[1])
    .map(pair => pair[0]);
}

// ---- per-language UI chrome (template placeholders) ----------------------

const UI = {
  es: {
    htmlLang: 'es', ogLocale: 'es_ES', siteName: 'Hectareómetro',
    navDistances: 'Distancias', navLiters: 'Litros', navKilos: 'Kilos', navMoney: 'Dinero', navMenu: 'Menú',
    navMeasure: 'Medir una superficie', navMeasureDist: 'Medir distancias',
    navConverter: 'Conversor de superficies', navLengthConverter: 'Conversor de distancias', navVolumeConverter: 'Conversor de volumen',
    volumeConverterChipLabel: 'Litros a galones',
    converterChipLabel: 'Hectáreas a metros cuadrados',
    areaUnitsChipLabel: 'Las unidades de superficie',
    lengthConverterChipLabel: 'Kilómetros a millas',
    overlayPre: '¿Cuánto son', overlayPost: 'hectáreas',
    shareCta: '¿Te ha servido? Compártelo 👇', shareMore: 'Más opciones de compartir',
    labelLink: 'Link:', labelIframe: 'Iframe:', labelWidth: 'Ancho:', labelHeight: 'Alto:',
    relatedHeading: 'Mira otras cantidades', backText: '← Volver al Hectareómetro',
    faqHeading: 'Preguntas frecuentes',
    switchLabel: 'English',
    literToolPre: '¿Cuánta agua son', literSee: 'Ver',
    literAriaUnit: 'Unidad de volumen', literAriaDraw: 'Unidad del dibujo',
    literUnitOptions: '<option value="l" selected>litros</option>\n      <option value="gal">galones</option>\n      <option value="hm3">hm³</option>',
    relatedHeadingLiters: 'Mira otras cantidades de agua',
    backTextLiters: '← Volver a la herramienta de litros',
    literDownload: 'Descargar como imagen',
    kiloToolPre: '¿Cuánto son', kiloAriaUnit: 'Unidad de peso',
    kiloUnitOptions: '<option value="kg" selected>kilos</option>\n      <option value="lb">libras</option>\n      <option value="t">toneladas</option>',
    relatedHeadingKilos: 'Mira otros pesos',
    backTextKilos: '← Volver a la herramienta de kilos',
    moneyToolPre: '¿Cuánto son', moneyAriaScale: 'Cantidad y moneda',
    moneyTimeHeading: 'En tiempo de trabajo', moneyObjHeading: 'En cosas que conoces',
    relatedHeadingMoney: 'Mira otras cantidades de dinero',
    backTextMoney: '← Volver a la herramienta de dinero',
    distOverlayPre: '¿Hasta dónde llegaría en', distOverlayPost: '?',
    distAriaUnit: 'Unidad de distancia',
    distUnitOptions: '<option value="km" selected>km</option>\n      <option value="m">metros</option>\n      <option value="mi">millas</option>',
    relatedHeadingDistances: 'Mira otras distancias',
    backTextDistances: '← Volver a la herramienta de distancias',
    navArticles: 'Artículos',
    hubTitle: 'Artículos: cantidades y magnitudes explicadas | Hectareómetro',
    hubDescription: 'Artículos que explican cantidades difíciles de imaginar: hectáreas quemadas en incendios, los litros de una piscina olímpica y más, siempre dibujadas a escala.',
    hubH1: 'Artículos',
    hubIntro: 'Historias y guías sobre cantidades difíciles de imaginar: superficies, volúmenes de agua, pesos… siempre con la cifra dibujada a escala para que se entienda de verdad.',
    hubRead: 'Leer →',
    familyLabels: { hectareas: 'Hectáreas', litros: 'Litros', kilos: 'Kilos', distancias: 'Distancias', dinero: 'Dinero' },
    allArticles: 'Todos los artículos →',
    articlesHeading: 'Artículos',
    // 2026 layout chrome
    navHectares: 'Hectáreas', navMeasureShort: 'Medir',
    mapHint: 'Arrastra el mapa hasta tu ciudad',
    ladderHeading: 'En cosas conocidas',
    lensesHeading: '¿Cuánto es…?',
    shareSummary: 'Compartir o insertar',
    footerTagline: 'Cantidades difíciles de imaginar, dibujadas a escala.',
    lenses: {
      hectares: ['Hectáreas', '¿Cuánto son 1.000 hectáreas? Míralo sobre un mapa'],
      fires: ['Incendios hoy', 'Cada incendio forestal, dibujado a escala'],
      places: ['El tamaño real de los países', 'España, Groenlandia o Central Park sobre tu ciudad'],
      distances: ['Distancias', '¿Hasta dónde llegan 10 km?'],
      liters: ['Litros', '¿Cuánto es un millón de litros?'],
      kilos: ['Kilos', '¿Cuánto pesan 40.000 kilos?'],
      money: ['Dinero', '¿Cuánto es un millón de euros?'],
      measure: ['Medir una superficie', 'Dibuja sobre el mapa y te decimos cuántas hectáreas son'],
      measureDist: ['Medir distancias', 'Traza un recorrido punto a punto'],
      converter: ['Conversor de superficies', 'Hectáreas a m², acres y km²'],
      lengthConverter: ['Conversor de distancias', 'Kilómetros a millas, pies y yardas'],
      volumeConverter: ['Conversor de volumen', 'Litros a galones, pintas y m³'],
    },
    subHa: (radius, side) => `Un círculo de ${radius} de radio, o un cuadrado de ${side} de lado. Arrastra el mapa hasta tu ciudad para verlo a escala.`,
    ladderPct: (pct, name) => `El ${pct} % de ${name}`,
    ladderTimes: (n, name) => `${n} × ${name}`,
    ladderAbout: (name) => `≈ 1 ${name}`,
  },
  en: {
    htmlLang: 'en', ogLocale: 'en_GB', siteName: 'Hectareometer',
    navDistances: 'Distances', navLiters: 'Liters', navKilos: 'Kilos', navMoney: 'Money', navMenu: 'Menu',
    navMeasure: 'Measure an area', navMeasureDist: 'Measure a distance',
    navConverter: 'Area converter', navLengthConverter: 'Distance converter', navVolumeConverter: 'Volume converter',
    volumeConverterChipLabel: 'Liters to gallons',
    converterChipLabel: 'Hectares to square meters',
    areaUnitsChipLabel: 'Area units',
    lengthConverterChipLabel: 'Kilometers to miles',
    overlayPre: 'How big are', overlayPost: 'hectares',
    shareCta: 'Found it useful? Share it 👇', shareMore: 'More sharing options',
    labelLink: 'Link:', labelIframe: 'Iframe:', labelWidth: 'Width:', labelHeight: 'Height:',
    relatedHeading: 'See other amounts', backText: '← Back to the Hectareometer',
    faqHeading: 'Frequently asked questions',
    switchLabel: 'Español',
    literToolPre: 'How much water is', literSee: 'Show',
    literAriaUnit: 'Volume unit', literAriaDraw: 'Drawing unit',
    literUnitOptions: '<option value="gal" selected>gallons</option>\n      <option value="l">litres</option>\n      <option value="acft">acre-feet</option>',
    relatedHeadingLiters: 'See other amounts of water',
    backTextLiters: '← Back to the liters tool',
    literDownload: 'Download as image',
    kiloToolPre: 'How heavy is', kiloAriaUnit: 'Weight unit',
    kiloUnitOptions: '<option value="lb" selected>pounds</option>\n      <option value="kg">kilos</option>\n      <option value="t">tonnes</option>',
    relatedHeadingKilos: 'See other weights',
    backTextKilos: '← Back to the kilos tool',
    moneyToolPre: 'How much is', moneyAriaScale: 'Amount and currency',
    moneyTimeHeading: 'In working time', moneyObjHeading: 'In things you know',
    relatedHeadingMoney: 'See other amounts of money',
    backTextMoney: '← Back to the money tool',
    distOverlayPre: 'How far would I get in', distOverlayPost: '?',
    distAriaUnit: 'Distance unit',
    distUnitOptions: '<option value="km" selected>km</option>\n      <option value="m">metres</option>\n      <option value="mi">miles</option>',
    relatedHeadingDistances: 'See other distances',
    backTextDistances: '← Back to the distances tool',
    navArticles: 'Articles',
    hubTitle: 'Articles: quantities and magnitudes explained | Hectareometer',
    hubDescription: 'Articles that explain hard-to-picture quantities: the litres in an Olympic swimming pool and more, always drawn to scale.',
    hubH1: 'Articles',
    hubIntro: 'Stories and guides about hard-to-picture quantities: areas, volumes of water, weights… always with the figure drawn to scale so it actually sinks in.',
    hubRead: 'Read →',
    familyLabels: { hectareas: 'Hectares', litros: 'Liters', kilos: 'Kilos', distancias: 'Distances', dinero: 'Money' },
    allArticles: 'All articles →',
    articlesHeading: 'Articles',
    // 2026 layout chrome
    navHectares: 'Hectares', navMeasureShort: 'Measure',
    mapHint: 'Drag the map to your city',
    ladderHeading: 'In familiar things',
    lensesHeading: 'How much is…?',
    shareSummary: 'Share or embed',
    footerTagline: 'Hard-to-picture quantities, drawn to scale.',
    lenses: {
      hectares: ['Hectares', 'How big are 1,000 hectares? See it on a map'],
      fires: ['Wildfires today', 'Every wildfire, drawn to scale'],
      places: ['True size of countries', 'Texas, Greenland or Central Park over your city'],
      distances: ['Distances', 'How far is 10 km?'],
      liters: ['Liters', 'How much is a million litres?'],
      kilos: ['Kilos', 'How heavy is 40,000 kg?'],
      money: ['Money', 'How much is a million dollars?'],
      measure: ['Measure an area', 'Draw on the map and get the hectares'],
      measureDist: ['Measure a distance', 'Trace a route point by point'],
      converter: ['Area converter', 'Hectares to m², acres and km²'],
      lengthConverter: ['Distance converter', 'Kilometres to miles, feet and yards'],
      volumeConverter: ['Volume converter', 'Litres to gallons, pints and m³'],
    },
    subHa: (radius, side) => `A circle with a ${radius} radius, or a square ${side} on each side. Drag the map to your city to see it to scale.`,
    ladderPct: (pct, name) => `${pct}% of ${name}`,
    ladderTimes: (n, name) => `${n} × ${name}`,
    ladderAbout: (name) => `≈ 1 ${name}`,
  },
};

// ---- 2026 layout: shared chrome ------------------------------------------
//
// Header, footer, lenses, share box and comparison ladder are generated here
// and injected into every template through {{HEAD_COMMON}}, {{HEADER}},
// {{FOOTER}}, {{LENSES_BLOCK}}, {{SHARE_BLOCK}} and {{LADDER}}. The hand pages
// receive the same markup via `node build/chrome.js` (see CLAUDE.md), so the
// chrome is written once.

const SVG = (inner, extra = '') => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"${extra}>${inner}</svg>`;
const ICONS = {
  menu: SVG('<path d="M4 7h16M4 12h16M4 17h16"/>'),
  share: SVG('<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="M8.6 13.5l6.8 4M15.4 6.5l-6.8 4"/>'),
  download: SVG('<path d="M12 3v12M6 11l6 6 6-6M4 21h16"/>'),
  whatsapp: SVG('<path d="M4 20l1.3-3.9A8 8 0 1 1 8.2 19z"/><path d="M9 9.5c0 3 2.5 5.5 5.5 5.5l1.2-1.5-1.8-1-1 .8c-.9-.4-1.8-1.3-2.2-2.2l.8-1-1-1.8z"/>'),
  x: SVG('<path d="M4 4l16 16M20 4L4 20"/>'),
  facebook: SVG('<path d="M14 8h3V4h-3a4 4 0 0 0-4 4v2H8v4h2v6h4v-6h3l1-4h-4V8z"/>'),
  field: SVG('<rect x="3" y="5" width="18" height="14" rx="1"/><circle cx="12" cy="12" r="2.5"/><path d="M12 5v14M3 9h3v6H3M21 9h-3v6h3"/>'),
  park: SVG('<path d="M12 3l6 8h-4l4 6H6l4-6H6z"/><path d="M12 17v4"/>'),
  city: SVG('<path d="M3 21h18M5 21V9l4-3 4 3v12M13 21V11l6-3v13"/>'),
  grid: SVG('<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M4 12h16M12 4v16"/>'),
  ha: SVG('<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="2"/>'),
  fire: SVG('<path d="M12 3c1 4 5 6 5 11a5 5 0 0 1-10 0c0-3 2-4 2-7 1 1 2 2 2 4 1-2 1-5 1-8z"/>'),
  globe: SVG('<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18"/>'),
  dist: SVG('<path d="M3 17l6-6 4 4 8-8"/><path d="M15 7h6v6"/>'),
  drop: SVG('<path d="M12 3s6 7 6 11a6 6 0 0 1-12 0c0-4 6-11 6-11z"/>'),
  weight: SVG('<path d="M6 21h12l1-12H5l1 12z"/><path d="M9 9V7a3 3 0 0 1 6 0v2"/>'),
  coin: SVG('<circle cx="12" cy="12" r="9"/><path d="M9 10h6M9 14h6M12 7v10"/>'),
  measure: SVG('<path d="M4 4h16v16H4z"/><path d="M4 12h16M12 4v16"/>'),
  ruler: SVG('<path d="M3 17L17 3l4 4L7 21z"/><path d="M14 6l1.5 1.5M11 9l1.5 1.5M8 12l1.5 1.5"/>'),
  convert: SVG('<path d="M4 7h13l-3-3M20 17H7l3 3"/>'),
};

// Reference areas for the comparison ladder on the hectare landings. Sources:
// Retiro 118 ha (Ayuntamiento de Madrid), Casa de Campo 1.722 ha (idem),
// Central Park 341 ha (NYC Parks), Hyde Park 142 ha (Royal Parks), Manhattan
// 59,1 km² (US Census land area), Barcelona 101,4 km² and Madrid 604,5 km²
// (INE, municipal area), Paris 105,4 km² (INSEE), Greater London 1.572 km²
// (ONS), Isle of Wight 380 km² (ONS), Gran Canaria 1.560 km² (ISTAC),
// Comunidad de Madrid 8.028 km² (INE), Luxembourg 2.586 km² (STATEC).
// Small references (only: [min, max] hectares of the page) so the 2-50 ha
// landings get a ladder too without changing the rungs of the older pages:
// Colosseum footprint 2,4 ha, Plaza de España de Sevilla 5 ha, Park Güell
// 17,18 ha, Vatican City 44 ha, Sydney Opera House 1,8 ha, Tower of London
// 4,9 ha, St James's Park 23 ha (Wikipedia / Royal Parks, checked 2026-11-11).
const LADDER_REFS = {
  es: [
    { ha: 2.4, one: 'Coliseo de Roma', many: 'Coliseos de Roma', d: '2,4 ha de planta', icon: 'city', only: [2, 60], pct: p => `El ${p} % del Coliseo de Roma` },
    { ha: 5, one: 'plaza de España de Sevilla', many: 'plazas de España de Sevilla', d: '5 ha', icon: 'city', only: [2, 60], pct: p => `El ${p} % de la plaza de España de Sevilla` },
    { ha: 17.2, one: 'parque Güell', many: 'parques Güell', d: '17 ha, Barcelona', icon: 'park', only: [2, 60], pct: p => `El ${p} % del parque Güell` },
    { ha: 44, one: 'Ciudad del Vaticano', many: 'Ciudades del Vaticano', d: '44 ha', icon: 'city', only: [2, 60], pct: p => `El ${p} % de la Ciudad del Vaticano` },
    { ha: 118, one: 'parque del Retiro', many: 'parques del Retiro', d: '118 ha, Madrid', icon: 'park' },
    { ha: 341, one: 'Central Park', many: 'Central Parks', d: '341 ha, Nueva York', icon: 'park' },
    { ha: 1722, one: 'Casa de Campo', many: 'Casas de Campo', d: '1.722 ha, Madrid', icon: 'park' },
    { ha: 5910, one: 'Manhattan', many: 'Manhattans', d: '5.910 ha', icon: 'city' },
    { ha: 10140, one: 'Barcelona', many: 'Barcelonas', d: '10.140 ha, el municipio', icon: 'city' },
    { ha: 60450, one: 'Madrid', many: 'Madrids', d: '60.450 ha, el municipio', icon: 'city' },
    { ha: 156000, one: 'Gran Canaria', many: 'Gran Canarias', d: '156.000 ha', icon: 'city' },
    { ha: 802800, one: 'Comunidad de Madrid', many: 'Comunidades de Madrid', d: '802.800 ha', icon: 'city' },
    { ha: 9222520, one: 'Portugal', many: 'veces Portugal', about: 'Como Portugal', d: '92.225 km² (DGT)', icon: 'city', only: [1e6, 1e12], pct: p => `El ${p} % de Portugal` },
    { ha: 50605000, one: 'España', many: 'veces España', about: 'Como España', d: '506.050 km² (INE)', icon: 'city', only: [1e6, 1e12], pct: p => `El ${p} % de España` },
    { ha: 196437500, one: 'México', many: 'veces México', about: 'Como México', d: '1.964.375 km² (INEGI)', icon: 'city', only: [1e6, 1e12], pct: p => `El ${p} % de México` },
    { ha: 983351700, one: 'Estados Unidos', many: 'veces Estados Unidos', about: 'Como Estados Unidos', d: '9.833.517 km² (Census)', icon: 'city', only: [1e6, 1e12], pct: p => `El ${p} % de Estados Unidos` },
  ],
  en: [
    { ha: 1.8, one: 'Sydney Opera House', many: 'Sydney Opera Houses', d: '1.8 ha', icon: 'city', only: [2, 60], pct: p => `${p}% of the Sydney Opera House` },
    { ha: 4.9, one: 'Tower of London', many: 'Towers of London', d: '4.9 ha', icon: 'city', only: [2, 60], pct: p => `${p}% of the Tower of London` },
    { ha: 23, one: 'St James\'s Park', many: 'St James\'s Parks', d: '23 ha, London', icon: 'park', only: [2, 60], pct: p => `${p}% of St James\'s Park` },
    { ha: 44, one: 'Vatican City', many: 'Vatican Cities', d: '44 ha', icon: 'city', only: [2, 60], pct: p => `${p}% of Vatican City` },
    { ha: 142, one: 'Hyde Park', many: 'Hyde Parks', d: '142 ha, London', icon: 'park' },
    { ha: 341, one: 'Central Park', many: 'Central Parks', d: '341 ha, New York', icon: 'park' },
    { ha: 5910, one: 'Manhattan', many: 'Manhattans', d: '5,910 ha', icon: 'city' },
    { ha: 10540, one: 'Paris', many: 'Parises', d: '10,540 ha, the city proper', icon: 'city' },
    { ha: 38000, one: 'Isle of Wight', many: 'Isles of Wight', d: '38,000 ha', icon: 'city' },
    { ha: 157200, one: 'Greater London', many: 'Greater Londons', d: '157,200 ha', icon: 'city' },
    { ha: 258600, one: 'Luxembourg', many: 'Luxembourgs', d: '258,600 ha, the country', icon: 'city' },
    { ha: 2121800, one: 'Wales', many: 'times Wales', about: 'About the size of Wales', d: '21,218 km² (ONS)', icon: 'city', only: [1e6, 1e12], pct: p => `${p}% of Wales` },
    { ha: 24437600, one: 'the UK', many: 'times the UK', about: 'About the size of the UK', d: '244,376 km² (ONS)', icon: 'city', only: [1e6, 1e12], pct: p => `${p}% of the UK` },
    { ha: 196437500, one: 'Mexico', many: 'times Mexico', about: 'About the size of Mexico', d: '1,964,375 km² (INEGI)', icon: 'city', only: [1e6, 1e12], pct: p => `${p}% of Mexico` },
    { ha: 983351700, one: 'the United States', many: 'times the United States', about: 'About the size of the US', d: '9,833,517 km² (Census)', icon: 'city', only: [1e6, 1e12], pct: p => `${p}% of the United States` },
  ],
};

function sectionOf(page) {
  return page.section || 'hectareas';
}

// ---- og:image (the circle over the map) ------------------------------------
//
// `node build/og-images.js` renders images/og/<lang>-<slug>.png (1200x630,
// OpenStreetMap tiles + the page's circle + its answer) for every page that
// has a map preset; see ogTargets(). Pages whose image exists get it as
// og:image / twitter:image; the rest keep the logo. Run it after adding a
// quantity or a map-preset article, then regenerate.
const OG_DIR = path.join(ROOT, 'images', 'og');

function ogNameFor(page) {
  // Articles carry their slug; hectare landings derive it from the key. The
  // liters/kilos/money landings share numeric keys with the hectare ones, so
  // they get a section-prefixed name (no image is rendered for them: logo).
  const slug = page.slug || (!page.section ? slugFor(page.lang, page.key) : `${page.section}-${page.key}`);
  return `${page.lang}-${slug}`;
}

function ogImageUrl(page) {
  const name = ogNameFor(page);
  const ext = ['.jpg', '.png'].find(e => fs.existsSync(path.join(OG_DIR, name + e)));
  return ext ? `${BASE_URL}/images/og/${name}${ext}` : `${BASE_URL}/images/logo.png`;
}

// Map placeholder (images/map/<name>-800|1200.jpg): a static picture of the
// same map + circle, shown over #map until Google Maps has its tiles (see
// mapPlaceholderReady() in hectareas-utils.js). Pages that start from URL
// params drop it on load, since the picture shows the default place.
function mapPlaceholderFiles(page) {
  const name = ogNameFor(page);
  const dir = path.join(ROOT, 'images', 'map');
  const ok = ['-800', '-1200'].every(sfx => fs.existsSync(path.join(dir, name + sfx + '.jpg')));
  return ok ? { small: `/images/map/${name}-800.jpg`, large: `/images/map/${name}-1200.jpg` } : null;
}

const MAP_SIZES = '(min-width: 981px) 60vw, 100vw';

function mapPreloadTag(page) {
  const f = mapPlaceholderFiles(page);
  return f ? `<link rel="preload" as="image" imagesrcset="${f.small} 800w, ${f.large} 1200w" imagesizes="${MAP_SIZES}" fetchpriority="high">` : '';
}

function mapPlaceholderImg(page) {
  const f = mapPlaceholderFiles(page);
  return f ? `<img class="map-placeholder" src="${f.large}" srcset="${f.small} 800w, ${f.large} 1200w" sizes="${MAP_SIZES}" width="1200" height="800" alt="" fetchpriority="high" decoding="async">` : '';
}

function ogImageTags(page) {
  const url = ogImageUrl(page);
  const isMap = url.indexOf('/images/og/') !== -1;
  return [
    `<meta property="og:image" content="${url}" />`,
    isMap ? '<meta property="og:image:width" content="1200" />' : '',
    isMap ? '<meta property="og:image:height" content="630" />' : '',
    `<meta name="twitter:card" content="${isMap ? 'summary_large_image' : 'summary'}">`,
    `<meta name="twitter:image" content="${url}">`,
  ].filter(Boolean).join('\n');
}

function parsePresets(page) {
  const extra = page.presetExtra || '';
  const num = k => { const m = extra.match(new RegExp('PRESET_' + k + ' = (-?[0-9.]+)')); return m ? parseFloat(m[1]) : undefined; };
  return { zoom: num('ZOOM'), lat: num('LAT'), lon: num('LON') };
}

// Everything og-images.js needs per image: where the map is, how big the
// circle is (metres), filled (hectares) or outline (distances), and the copy.
function ogTargets() {
  const out = [];
  const pushHa = (page, lat, lon, zoom) => {
    const ha = page.ha;
    const ff = (ha * 10000) / FOOTBALL_FIELD_M2;
    const ffText = ff < 10 ? fmt(ff, 1, page.lang) : fmt(Math.round(ff), 0, page.lang);
    const fields = page.lang === 'es' ? 'campos de fútbol' : 'football pitches';
    out.push({
      name: ogNameFor(page), lang: page.lang, lat, lon, zoom,
      radiusM: Math.sqrt((ha * 10000) / Math.PI), outline: false,
      title: page.h1, sub: page.ogSub || (page.path ? page.description : `≈ ${ffText} ${fields} · ${acres(ha, page.lang)} acres`),
    });
  };
  LANGS.forEach(lang => KEYS.forEach(key => {
    const page = buildPage(lang, key);
    if (!page.ha) return;
    const p = parsePresets(page);
    pushHa(page, p.lat || DEFAULT_MAP_LAT, p.lon || DEFAULT_MAP_LON, p.zoom || zoomForHa(page.ha));
  }));
  ARTICLES.concat(LANDINGS_WITH_PATH().filter(p => !p.noOg)).forEach(page => {
    const p = parsePresets(page);
    if (page.ha && p.zoom) pushHa(page, p.lat || DEFAULT_MAP_LAT, p.lon || DEFAULT_MAP_LON, p.zoom);
  });
  DIST_ARTICLES.forEach(page => {
    const p = parsePresets(page);
    if (!page.dist || !p.zoom) return;
    const toM = { km: 1000, m: 1, mi: 1609.344 }[page.distUnit || 'km'];
    out.push({
      name: ogNameFor(page), lang: page.lang, lat: p.lat || DEFAULT_MAP_LAT, lon: p.lon || DEFAULT_MAP_LON, zoom: p.zoom,
      radiusM: page.dist * toM, outline: true, title: page.h1, sub: page.description,
    });
  });
  // Hand pages: the homes (1 ha at zoom 17) and the distances tools (2 km / 1 mi).
  LANGS.forEach(lang => {
    out.push({
      name: `${lang}-home`, lang, lat: DEFAULT_MAP_LAT, lon: DEFAULT_MAP_LON, zoom: 17,
      radiusM: Math.sqrt(10000 / Math.PI), outline: false,
      title: lang === 'es' ? 'Una hectárea son 10.000 m². Así de grande es.' : 'A hectare is 10,000 m². This is how big.',
      sub: lang === 'es' ? '≈ 1,4 campos de fútbol · un cuadrado de 100 × 100 m' : '≈ 1.4 football pitches · a 100 × 100 m square',
    });
    out.push({
      name: lang === 'es' ? 'es-distancias' : 'en-distances', lang, lat: DEFAULT_MAP_LAT, lon: DEFAULT_MAP_LON, zoom: 12,
      radiusM: lang === 'es' ? 2000 : 1609.344, outline: true,
      title: lang === 'es' ? '¿Hasta dónde llegan 2 km?' : 'How far is 1 mile?',
      sub: lang === 'es' ? 'Dibuja cualquier distancia como un radio sobre el mapa' : 'Draw any distance as a radius on a real map',
    });
  });
  return out;
}

function headCommon() {
  return `  <!-- Google tag (gtag.js) -->
  <script async src="https://www.googletagmanager.com/gtag/js?id=G-7KGFGQLBRJ"></script>
  <script>
  window.dataLayer = window.dataLayer || [];
  function gtag(){dataLayer.push(arguments);}
  gtag('js', new Date());
  gtag('config', 'G-7KGFGQLBRJ');
</script>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#F7F6F2">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="icon" href="/favicon.ico" sizes="32x32 48x48">
<link rel="apple-touch-icon" href="/images/apple-touch-icon.png">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Inter+Tight:wght@700;800&family=Inter:wght@400;500;600&display=swap" rel="stylesheet">
<link href="/css/style.css" rel="stylesheet">
<script src="/js/site.js" defer></script>`;
}

function navLinksHtml(lang, section) {
  const ui = UI[lang];
  const items = [
    ['hectareas', homePath(lang), ui.navHectares],
    ['distancias', distancesPath(lang), ui.navDistances],
    ['litros', litersPath(lang), ui.navLiters],
    ['kilos', kilosPath(lang), ui.navKilos],
    ['dinero', moneyPath(lang), ui.navMoney],
    ['medir', measurePath(lang), ui.navMeasureShort],
    ['articulos', articlesHubPath(lang), ui.navArticles],
  ];
  return items.map(([id, href, label]) => `      <a href="${href}"${id === section ? ' aria-current="page"' : ''}>${escapeHtml(label)}</a>`).join('\n');
}

// langSwitch: the `<a href hreflang>` the page already builds for its sibling.
function headerHtml(lang, section, langSwitch) {
  const ui = UI[lang];
  const sw = langSwitch ? langSwitch.replace('<a ', '<a class="btn-ghost" ') : '';
  return `<header class="site-header">
  <div class="wrap">
    <a class="brand" href="${homePath(lang)}"><i></i>${ui.siteName}</a>
    <nav class="site-nav" id="site-nav" aria-label="${ui.navMenu}">
${navLinksHtml(lang, section)}
    </nav>
    <div class="hdr-actions">
      ${sw}
      <button type="button" class="btn-ghost btn-icon nav-toggle" aria-expanded="false" aria-controls="site-nav" aria-label="${ui.navMenu}">${ICONS.menu}</button>
    </div>
  </div>
</header>`;
}

function footerHtml(lang) {
  const ui = UI[lang];
  const links = [
    [homePath(lang), ui.siteName],
    [FIRES_PATHS[lang], ui.lenses.fires[0]],
    [PLACES_HUB[lang].path, ui.lenses.places[0]],
    [measurePath(lang), ui.navMeasure],
    [measureDistancePath(lang), ui.navMeasureDist],
    [distancesPath(lang), ui.navDistances],
    [litersPath(lang), ui.navLiters],
    [kilosPath(lang), ui.navKilos],
    [moneyPath(lang), ui.navMoney],
    [converterPath(lang), ui.navConverter],
    [lengthConverterPath(lang), ui.navLengthConverter],
    [volumeConverterPath(lang), ui.navVolumeConverter],
    [articlesHubPath(lang), ui.navArticles],
    [aboutPath(lang), ABOUT[lang].footerLabel],
  ];
  return `<footer class="site-footer">
  <div class="wrap">
    <div>
      <a class="brand" href="${homePath(lang)}"><i></i>${ui.siteName}</a>
      <p>${escapeHtml(ui.footerTagline)}</p>
    </div>
    <ul class="footer-links">
${links.map(([href, label]) => `      <li><a href="${href}">${escapeHtml(label)}</a></li>`).join('\n')}
    </ul>
    <p>by Penguinjournals and <a href="https://twitter.com/buzzkomarketing">@BuzzkoMarketing</a></p>
  </div>
</footer>`;
}

// The other tools, each with an example question. `section` is left out.
function lensesBlockHtml(lang, section) {
  const ui = UI[lang];
  const all = [
    ['hectares', 'hectareas', homePath(lang), 'ha'],
    ['fires', 'incendios', FIRES_PATHS[lang], 'fire'],
    ['places', 'lugares', PLACES_HUB[lang].path, 'globe'],
    ['distances', 'distancias', distancesPath(lang), 'dist'],
    ['liters', 'litros', litersPath(lang), 'drop'],
    ['kilos', 'kilos', kilosPath(lang), 'weight'],
    ['money', 'dinero', moneyPath(lang), 'coin'],
    ['measure', 'medir', measurePath(lang), 'measure'],
    ['measureDist', 'medir-dist', measureDistancePath(lang), 'ruler'],
    ['converter', 'conv-area', converterPath(lang), 'convert'],
    ['lengthConverter', 'conv-dist', lengthConverterPath(lang), 'convert'],
    ['volumeConverter', 'conv-vol', volumeConverterPath(lang), 'convert'],
  ].filter(([, id]) => id !== section);
  const cards = all.map(([key, , href, icon]) => {
    const [label, example] = ui.lenses[key];
    return `      <a class="lens" href="${href}"><span class="k">${ICONS[icon]}${escapeHtml(label)}</span><span class="e">${escapeHtml(example)}</span></a>`;
  }).join('\n');
  return `  <section class="section lenses-block">
    <h2 class="eyebrow">${escapeHtml(ui.lensesHeading)}</h2>
    <div class="lenses">
${cards}
    </div>
  </section>`;
}

// Collapsed share/embed box. The ids are what hectareas-utils.js writes to.
function shareBlockHtml(lang, withIframe = true) {
  const ui = UI[lang];
  const strip = s => s.replace(/:\s*$/, '');
  const iframe = withIframe ? `
    <label for="iframe-share">${strip(ui.labelIframe)}</label>
    <textarea id="iframe-share" rows="3" readonly></textarea>
    <div class="share-size">
      <div><label for="iframe-share-width">${strip(ui.labelWidth)}</label><input type="text" id="iframe-share-width" class="customizable-parameter" inputmode="numeric"></div>
      <div><label for="iframe-share-height">${strip(ui.labelHeight)}</label><input type="text" id="iframe-share-height" class="customizable-parameter" inputmode="numeric"></div>
    </div>` : '';
  return `<details class="share">
  <summary>${ICONS.share} ${escapeHtml(ui.shareSummary)}</summary>
  <div class="share-body">
    <div class="share-icons">
      <a id="whatsapp-share" href="" target="_blank" rel="noopener" aria-label="WhatsApp">${ICONS.whatsapp}</a>
      <a id="twitter-share" href="" target="_blank" rel="noopener" aria-label="X / Twitter">${ICONS.x}</a>
      <a id="facebook-share" href="" target="_blank" rel="noopener" aria-label="Facebook">${ICONS.facebook}</a>
    </div>
    <label for="url-share">${strip(ui.labelLink)}</label>
    <input type="text" id="url-share" readonly>${iframe}
  </div>
</details>`;
}

// Comparison ladder for the hectare landings: football fields first (the one
// query the site ranks top-3 for), then the two or three references whose
// ratio reads best, then the raw units linking to the converter.
function ladderHtml(page) {
  if (!page.ha || page.path || page.key === 'comparison') return '';
  const lang = page.lang;
  const ui = UI[lang];
  const ha = page.ha;
  const n = fmt(ha, 0, lang);
  const ff = (ha * 10000) / FOOTBALL_FIELD_M2;
  const big = v => lang === 'es' ? `${fmt(v / 1e6, v < 1e8 ? 1 : 0, 'es')} millones de` : `${fmt(v / 1e6, v < 1e8 ? 1 : 0, 'en')} million`;
  const ffText = ff < 10 ? fmt(ff, 1, lang) : ff >= 1e6 ? big(ff) : fmt(Math.round(ff), 0, lang);
  const ffLabel = lang === 'es'
    ? (ff >= 0.95 && ff < 1.05 ? 'campo de fútbol' : 'campos de fútbol')
    : (ff >= 0.95 && ff < 1.05 ? 'football pitch' : 'football pitches');
  const squares = Math.min(40, Math.floor(ff));
  const half = ff - Math.floor(ff) >= 0.3 && squares < 40 ? '<i class="half"></i>' : '';
  const pict = ff >= 1 ? `<span class="pict" aria-hidden="true">${'<i></i>'.repeat(squares)}${half}</span>` : '';
  const rungs = [`      <a class="rung" href="${pathFor(lang, 'comparison')}"><span class="ic">${ICONS.field}</span><span class="t"><span class="n">${ffText} ${ffLabel}</span><span class="d">${lang === 'es' ? 'de 105 × 68 m' : '105 × 68 m each'}</span>${pict}</span><span class="go">›</span></a>`];
  const refs = LADDER_REFS[lang]
    .filter(r => !r.only || (ha >= r.only[0] && ha <= r.only[1]))
    .map(r => ({ r, ratio: ha / r.ha }))
    .filter(x => x.ratio >= 0.08 && x.ratio <= 400 && Math.abs(x.ratio - 1) > 0.01)
    .sort((a, b) => Math.abs(Math.log10(a.ratio) - 0.7) - Math.abs(Math.log10(b.ratio) - 0.7))
    .slice(0, 3)
    .sort((a, b) => a.r.ha - b.r.ha);
  refs.forEach(({ r, ratio }) => {
    let label;
    if (ratio >= 1.5) {
      label = `${ratio < 10 ? fmt(ratio, 1, lang) : fmt(Math.round(ratio), 0, lang)} ${r.many}`;
    } else if (ratio >= 0.95) {
      label = r.about || ui.ladderAbout(r.one);
    } else {
      const pct = fmt(Math.round(ratio * 100), 0, lang);
      label = r.pct ? r.pct(pct) : ui.ladderPct(pct, r.one);
    }
    rungs.push(`      <div class="rung"><span class="ic">${ICONS[r.icon]}</span><span class="t"><span class="n">${escapeHtml(label)}</span><span class="d">${escapeHtml(r.d)}</span></span></div>`);
  });
  const m2 = fmt(ha * 10000, 0, lang);
  const km2 = fmt(ha / 100, ha % 100 === 0 || ha >= 1e5 ? 0 : 2, lang);
  const ac = ha * ACRES_PER_HECTARE >= 1e6 ? big(ha * ACRES_PER_HECTARE).replace(/ de$/, '') : acres(ha, lang);
  const lastN = ha >= 1e6 ? `${km2} km²` : `${m2} m²`;
  const lastD = ha >= 1e6 ? `${big(ha).replace(/ de$/, '')} ha · ${ac} acres` : `${km2} km² · ${ac} acres`;
  rungs.push(`      <a class="rung" href="${converterPath(lang)}?a=${Number(ha.toPrecision(8))}&amp;u=ha"><span class="ic">${ICONS.grid}</span><span class="t"><span class="n">${lastN}</span><span class="d">${lastD}</span></span><span class="go">›</span></a>`);
  const heading = page.ladderName
    ? `${escapeHtml(page.ladderName)} ${lang === 'es' ? 'en cosas conocidas' : 'in familiar things'}`
    : `${n} ${lang === 'es' ? (ha === 1 ? 'hectárea' : 'hectáreas') : (ha === 1 ? 'hectare' : 'hectares')} ${lang === 'es' ? 'en cosas conocidas' : 'in familiar things'}`;
  return `      <h2 class="eyebrow">${heading}</h2>
      <div class="ladder">
${rungs.join('\n')}
      </div>`;
}

// Unit selector of the hectares tool (#hectareas-unit, read by js/hectareas.js).
// Ids and factors come from js/area-converter-data.js; labels are kept short
// so the control card stays on one line on a phone.
const AREA_TOOL_UNITS = {
  es: [['ha', 'hectáreas'], ['km2', 'km²'], ['m2', 'm²'], ['acre', 'acres'], ['mi2', 'millas²'], ['ft2', 'pies²']],
  en: [['ha', 'hectares'], ['acre', 'acres'], ['mi2', 'sq miles'], ['km2', 'km²'], ['ft2', 'sq feet'], ['m2', 'm²']],
};

function areaUnitSelectHtml(lang, selected = 'ha') {
  const known = new Set(areaData.AREA_UNITS.map(u => u.id).concat('ha'));
  const opts = AREA_TOOL_UNITS[lang].filter(([id]) => known.has(id))
    .map(([id, label]) => `<option value="${id}"${id === selected ? ' selected' : ''}>${label}</option>`).join('');
  return `<select id="hectareas-unit" aria-label="${lang === 'es' ? 'Unidad de superficie' : 'Area unit'}">${opts}</select>`;
}

// Everything a template needs that is not page-specific. `langSwitch` is the
// page's own sibling link; `withIframe` toggles the embed fields.
function chromeFor(lang, section, langSwitch, withIframe = true) {
  return {
    HEAD_COMMON: headCommon(),
    HEADER: headerHtml(lang, section, langSwitch),
    FOOTER: footerHtml(lang),
    LENSES_BLOCK: lensesBlockHtml(lang, section),
    SHARE_BLOCK: shareBlockHtml(lang, withIframe),
    SECTION: section,
    MAP_HINT: UI[lang].mapHint,
    ICON_DOWNLOAD: ICONS.download,
  };
}

// ---- URL / slug helpers --------------------------------------------------

function slugFor(lang, key) {
  if (key === 'comparison') {
    return lang === 'es' ? 'hectarea-campo-de-futbol' : 'hectare-football-field';
  }
  const ha = Number(key);
  if (lang === 'es') return ha === 1 ? '1-hectarea' : `${ha}-hectareas`;
  return ha === 1 ? '1-hectare' : `${ha}-hectares`;
}

// Where the page file lives, e.g. '/400-hectareas/' or '/en/400-hectares/'.
function physicalPathFor(lang, key) {
  const prefix = lang === 'es' ? '' : '/en';
  return `${prefix}/${slugFor(lang, key)}/`;
}

// The page's canonical URL path, used by every link, canonical and hreflang.
// /1-hectarea/ canonicalises to the Spanish home (since 2026-12-10): both
// answered «cuánto es una hectárea» with the same 1 ha map and split those
// queries at position ~8 in Search Console. The file still exists for old
// links, but it leaves the sitemap and every internal link points at «/».
// /en/1-hectare/ keeps its own URL: in English it clearly beats /en/.
function pathFor(lang, key) {
  if (lang === 'es' && Number(key) === 1) return '/';
  return physicalPathFor(lang, key);
}

function homePath(lang) {
  return lang === 'es' ? '/' : '/en/';
}

// The distances tool pages are hand-maintained (like the homepages) but the
// generator links to them (navbar/footer) and lists them in the sitemap.
function distancesPath(lang) {
  return lang === 'es' ? '/distancias/' : '/en/distances/';
}

// The liters tool pages are hand-maintained too (see CLAUDE.md).
function litersPath(lang) {
  return lang === 'es' ? '/litros/' : '/en/liters/';
}

// And so are the kilos tool pages.
function kilosPath(lang) {
  return lang === 'es' ? '/kilos/' : '/en/kilos/';
}

// And so are the money tool pages.
function moneyPath(lang) {
  return lang === 'es' ? '/dinero/' : '/en/money/';
}

// The measure tool (draw a shape on the map, get its area) is hand-maintained.
function measurePath(lang) {
  return lang === 'es' ? '/medir-superficie/' : '/en/measure-area/';
}

// Its distance sibling (draw a route on the map, get its length) is
// hand-maintained too; it shares the measure engine (js/measure.js).
function measureDistancePath(lang) {
  return lang === 'es' ? '/medir-distancias/' : '/en/measure-distance/';
}

// The area converter is hand-maintained too. It is NOT in the navbar (only
// footer, homes and related links), by design.
function converterPath(lang) {
  return lang === 'es' ? '/hectareas-a-metros-cuadrados/' : '/en/hectares-to-square-meters/';
}

// Its distance sibling (km, miles, metres, feet, nautical miles…), also
// hand-maintained and also out of the navbar by design: the four converters
// live in the footer, the unit hubs and the spokes.
function lengthConverterPath(lang) {
  return lang === 'es' ? '/kilometros-a-millas/' : '/en/kilometers-to-miles/';
}

// The articles hub, unlike the tool pages, IS generated (writeArticlesHub):
// it lists every editorial article of its language from ALL_ARTICLES, so a
// new article shows up there without touching anything else.
// About page: who is behind the site and which part an AI agent does. Linked
// from the footer of every page (footerHtml), so the disclosure is one click
// away from any content.
function aboutPath(lang) {
  return lang === 'es' ? '/acerca-de/' : '/en/about/';
}

function articlesHubPath(lang) {
  return lang === 'es' ? '/articulos/' : '/en/articles/';
}

function fullUrl(lang, key) {
  return BASE_URL + pathFor(lang, key);
}

// ---- real-world comparisons ---------------------------------------------
//
// Areas of the 2-50 and 200 ha entries, checked 2026-11-11 (Wikipedia unless
// noted): Colosseum 189 × 156 m, base 24.000 m² (en.wikipedia.org/wiki/Colosseum);
// Mezquita-Catedral de Córdoba 23.400 m²; Plaza de Mayo 19.713-23.665 m²;
// El Escorial 33.327 m²; Plaza de España (Madrid) 36.900 m²; Zócalo 46.800 m²;
// Plaza de España (Sevilla) ~50.000 m²; Plaça de Catalunya 5 ha; Great Pyramid
// 230,3 m side = 5,3 ha; Real Jardín Botánico 8 ha; Pentagon 11,6 ha; Campo
// del Moro 200.266 m²; Park Güell 17,18 ha; Taj Mahal complex 17 ha; Ciudad de
// las Artes y las Ciencias ~350.000 m² (valencia.es); Disneyland Park "over
// 100 acres (40 ha)"; Vatican City 44 ha (the conventional figure; some
// sources give 49); Forbidden City 72 ha; Monaco 208 ha since the Mareterra
// reclamation of dec-2024 (older entries below still say 202); Regent's Park
// 166 ha; Sydney Opera House 1,8 ha; MCG field ~173 × 148 m ≈ 2 ha;
// Federation Square 3,2 ha; Tower of London 4,9 ha; Windsor Castle 5,3 ha;
// White House grounds 7,3 ha; Place de la Concorde 7,6 ha; Green Park 19 ha
// and St James's Park 23 ha (Royal Parks); American football field with end
// zones 360 × 160 ft = 0,535 ha.

const COMPARISONS = {
  es: {
    1: [
      'un campo de rugby con sus zonas de marca (~1 ha)',
      'la Plaza Mayor de Madrid (unos 1,2 ha)',
      'una manzana del Ensanche de Barcelona (la «illa» de Cerdà, ~1,2 ha)',
    ],
    2: [
      'la planta del Coliseo de Roma (unas 2,4 ha)',
      'la Mezquita-Catedral de Córdoba (2,3 ha)',
      'la Plaza de Mayo de Buenos Aires (unas 2 ha)',
    ],
    3: [
      'el Monasterio de El Escorial (3,3 ha)',
      'algo menos que la Plaza de España de Madrid (3,7 ha)',
      'dos manzanas y media del Ensanche de Barcelona (~1,2 ha cada una)',
    ],
    4: [
      'algo más que la Plaza de España de Madrid (3,7 ha)',
      'algo menos que el Zócalo de Ciudad de México (4,7 ha)',
      'el Monasterio de El Escorial y un poco más (3,3 ha)',
    ],
    5: [
      'la Plaza de España de Sevilla (unas 5 ha)',
      'la Plaza de Cataluña de Barcelona (unas 5 ha)',
      'la base de la Gran Pirámide de Guiza (5,3 ha)',
    ],
    10: [
      'algo más que el Real Jardín Botánico de Madrid (8 ha)',
      'algo menos que el edificio del Pentágono (11,6 ha)',
      'dos veces la Plaza de España de Sevilla (5 ha)',
    ],
    20: [
      'los jardines del Campo del Moro de Madrid (unas 20 ha)',
      'algo más que el Parque Güell de Barcelona (17 ha)',
      'algo más que el recinto del Taj Mahal (17 ha)',
    ],
    30: [
      'algo menos que la Ciudad de las Artes y las Ciencias de Valencia (35 ha)',
      'dos tercios de la Ciudad del Vaticano (44 ha)',
      'tres cuartas partes del parque Disneyland de California (unas 40 ha)',
    ],
    50: [
      'algo más que la Ciudad del Vaticano (44 ha)',
      'dos tercios de la Ciudad Prohibida de Pekín (72 ha)',
      'algo menos de la mitad del Parque del Retiro de Madrid (118 ha)',
    ],
    100: [
      'el Parque del Retiro de Madrid (unas 118 ha)',
      'la mitad del Principado de Mónaco (todo el país mide 202 ha)',
      'más de dos veces el recinto de la Ciudad del Vaticano (44 ha)',
    ],
    200: [
      'casi todo el Principado de Mónaco (208 ha)',
      'algo más que Regent\'s Park de Londres (166 ha)',
      'el Parque del Retiro de Madrid más de una vez y media (118 ha)',
    ],
    300: [
      'Central Park de Nueva York (unas 341 ha)',
      'el doble del Hyde Park de Londres (142 ha)',
      'la primera sección del Bosque de Chapultepec, en Ciudad de México (~274 ha)',
    ],
    400: [
      'el doble del Principado de Mónaco (202 ha cada uno)',
      'algo más que Central Park de Nueva York (341 ha)',
      'casi tres veces el Hyde Park de Londres (142 ha)',
    ],
    500: [
      'unas cuatro veces el Parque del Retiro de Madrid (118 ha)',
      'dos veces y media el Principado de Mónaco (202 ha)',
      'casi el doble de la primera sección del Bosque de Chapultepec (~274 ha)',
    ],
    1000: [
      'el Bois de Boulogne de París (unas 846 ha)',
      'el aeropuerto de Londres-Heathrow (~1.270 ha)',
      'casi tres veces Central Park de Nueva York (341 ha)',
    ],
    2000: [
      'el Bois de Boulogne y el Bois de Vincennes de París juntos (~1.840 ha)',
      'un tercio de la isla de Manhattan (~5.900 ha)',
      'unas seis veces Central Park de Nueva York (341 ha)',
    ],
    3000: [
      'el aeropuerto Adolfo Suárez Madrid-Barajas (unas 3.050 ha)',
      'la mitad de la isla de Manhattan (~5.900 ha)',
      'unas nueve veces Central Park de Nueva York (341 ha)',
    ],
    4000: [
      'casi todo el municipio de Bilbao (unas 4.137 ha)',
      'dos tercios de la isla de Manhattan (~5.900 ha)',
      'unas doce veces Central Park de Nueva York (341 ha)',
    ],
    5000: [
      'casi toda la isla de Manhattan (~5.900 ha)',
      'la mitad de la ciudad de Barcelona (~10.100 ha)',
      'unas quince veces Central Park de Nueva York (341 ha)',
    ],
    10000: [
      'un cuadrado de 10 × 10 kilómetros (100 km²)',
      'toda la ciudad de Barcelona (~10.100 ha)',
      'casi el doble de la isla de Manhattan (~5.900 ha)',
    ],
    15000: [
      'casi todo el país de Liechtenstein (~16.000 ha)',
      'una vez y media la ciudad de Barcelona (~10.100 ha)',
      'unas cuarenta y cuatro veces Central Park de Nueva York (341 ha)',      'todo <a href="/cuanto-mide-el-mapa-de-gta-6/">el mapa de GTA 6</a> con su mar, según las estimaciones (~15.000 ha)',
    ],
    20000: [
      'casi el doble de la ciudad de Barcelona (~10.100 ha)',
      'más que todo el país de Liechtenstein (~16.000 ha)',
      'un tercio del término municipal de Madrid (~60.400 ha)',
    ],
    30000: [
      'la mitad del término municipal de Madrid (~60.400 ha)',
      'casi el doble del país de Liechtenstein (~16.000 ha)',
      'unas tres veces la ciudad de Barcelona (~10.100 ha)',
    ],
    50000: [
      'casi toda la isla de Ibiza (~57.200 ha)',
      'cuatro quintas partes del término municipal de Madrid (~60.400 ha)',
      'unas cinco veces la ciudad de Barcelona (~10.100 ha)',
    ],
    100000: [
      'casi el doble de la isla de Ibiza (~57.200 ha)',
      'una vez y media el término municipal de Madrid (~60.400 ha)',
      'dos tercios de la isla de Gran Canaria (~156.000 ha)',
    ],
    200000: [
      'algo más que toda la provincia de Guipúzcoa (~198.000 ha)',
      'más que la isla de Gran Canaria (~156.000 ha)',
      'más de tres veces el término municipal de Madrid (~60.400 ha)',
    ],
  },
  en: {
    1: [
      'a rugby pitch including its in-goal areas (~1 ha)',
      "London's Trafalgar Square (~1.2 ha)",
      "a city block in Barcelona's Eixample (~1.2 ha)",
    ],
    2: [
      'the footprint of the Colosseum in Rome (about 2.4 ha)',
      'a little more than the Sydney Opera House (1.8 ha)',
      'the playing field of the Melbourne Cricket Ground (about 2 ha)',
    ],
    3: [
      'Federation Square in Melbourne (3.2 ha)',
      'the monastery of El Escorial, near Madrid (3.3 ha)',
      'five and a half American football fields, end zones included (0.54 ha each)',
    ],
    4: [
      'most of the Tower of London (4.9 ha)',
      'Federation Square in Melbourne and a quarter more (3.2 ha)',
      'seven and a half American football fields, end zones included (0.54 ha each)',
    ],
    5: [
      'the Tower of London (4.9 ha)',
      'the grounds of Windsor Castle (5.3 ha)',
      'the base of the Great Pyramid of Giza (5.3 ha)',
    ],
    10: [
      'a little less than the Pentagon building (11.6 ha)',
      'more than the White House grounds (7.3 ha)',
      'Place de la Concorde in Paris and a third more (7.6 ha)',
    ],
    20: [
      'Green Park in London (19 ha)',
      'a little less than St James\'s Park in London (23 ha)',
      'a little more than the Taj Mahal complex (17 ha)',
    ],
    30: [
      'St James\'s Park in London and a third more (23 ha)',
      'about two-thirds of Vatican City (44 ha)',
      'three-quarters of Disneyland Park in California (about 40 ha)',
    ],
    50: [
      'a little more than Vatican City (44 ha)',
      'about two-thirds of the Forbidden City in Beijing (72 ha)',
      'about a third of Hyde Park in London (142 ha)',
    ],
    100: [
      "London's Hyde Park (~142 ha)",
      'half of the Principality of Monaco (the whole country is 202 ha)',
      'more than twice the grounds of Vatican City (44 ha)',
    ],
    200: [
      'almost the whole of Monaco (208 ha)',
      'a little more than Regent\'s Park in London (166 ha)',
      'Hyde Park and almost half as much again (142 ha)',
    ],
    300: [
      "New York's Central Park (~341 ha)",
      "twice London's Hyde Park (142 ha)",
      'one and a half times the Principality of Monaco (202 ha)',
    ],
    400: [
      'twice the Principality of Monaco (202 ha each)',
      "slightly more than New York's Central Park (341 ha)",
      "almost three times London's Hyde Park (142 ha)",
    ],
    500: [
      "about three and a half times London's Hyde Park (142 ha)",
      'two and a half times the Principality of Monaco (202 ha)',
      "one and a half times New York's Central Park (341 ha)",
    ],
    1000: [
      'the Bois de Boulogne in Paris (~846 ha)',
      'London Heathrow airport (~1,270 ha)',
      "almost three times New York's Central Park (341 ha)",
    ],
    2000: [
      'the Bois de Boulogne and Bois de Vincennes in Paris combined (~1,840 ha)',
      'a third of the island of Manhattan (~5,900 ha)',
      "about six times New York's Central Park (341 ha)",
    ],
    3000: [
      'Madrid-Barajas airport (~3,050 ha)',
      'half of the island of Manhattan (~5,900 ha)',
      "about nine times New York's Central Park (341 ha)",
    ],
    4000: [
      'two-thirds of the island of Manhattan (~5,900 ha)',
      "about twelve times New York's Central Park (341 ha)",
      'the Principality of Monaco roughly twenty times over (202 ha)',
    ],
    5000: [
      'most of the island of Manhattan (~5,900 ha)',
      'about half the city of Paris (~10,500 ha)',
      "roughly fifteen times New York's Central Park (341 ha)",
    ],
    10000: [
      'a square 10 × 10 kilometres (100 km²)',
      'the whole city of Paris (~10,500 ha)',
      'almost twice the island of Manhattan (~5,900 ha)',
    ],
    15000: [
      'almost the whole country of Liechtenstein (~16,000 ha)',
      'one and a half times the city of Paris (~10,500 ha)',
      "about forty-four times New York's Central Park (341 ha)",      'the whole <a href="/en/how-big-is-the-gta-6-map/">GTA 6 map</a>, sea included, going by the estimates (~15,000 ha)',
    ],
    20000: [
      'larger than the entire country of Liechtenstein (~16,000 ha)',
      'almost twice the city of Paris (~10,500 ha)',
      'over three times the island of Manhattan (~5,900 ha)',
    ],
    30000: [
      'half the municipality of Madrid (~60,400 ha)',
      'almost twice the country of Liechtenstein (~16,000 ha)',
      'nearly three times the city of Paris (~10,500 ha)',
    ],
    50000: [
      'almost the whole island of Ibiza (~57,200 ha)',
      'about five times the city of Paris (~10,500 ha)',
      'three times the country of Liechtenstein (~16,000 ha)',
    ],
    100000: [
      'almost two-thirds of Greater London (~157,200 ha)',
      'ten times the city of Paris (~10,500 ha)',
      'almost twice the island of Ibiza (~57,200 ha)',
    ],
    200000: [
      'larger than the whole of Greater London (~157,200 ha)',
      'more than the island of Gran Canaria (~156,000 ha)',
      'about three-quarters of the country of Luxembourg (~258,600 ha)',
    ],
  },
};

// ---- page content builders ----------------------------------------------

// Latitude the tool centres on when a page sets no PRESET_LAT (the default in
// js/hectareas.js). Only used to size the zoom below.
const DEFAULT_MAP_LAT = 43.3086485;
const DEFAULT_MAP_LON = -1.9667056;
// Narrowest map viewport we design for, in CSS pixels (mobile is ~72% of
// sessions). The circle has to fit inside it at the preset zoom.
const MAP_MIN_WIDTH_PX = 260;

// Without this every quantity page loaded at the js default zoom of 12, where
// 1 ha is a 4-pixel dot and 200.000 ha overflow the viewport entirely. Pick the
// closest zoom in that still fits the whole circle: Web Mercator ground
// resolution is 156543.03 * cos(lat) / 2^zoom metres per pixel.
// Lengths for the landing FAQs: metres below 1 km, kilometres above.
function lenEs(m) {
  return m >= 1000 ? `${fmt(m / 1000, 2, 'es')} km` : `${fmt(Math.round(m), 0, 'es')} metros`;
}

function lenEn(m) {
  return m >= 1000 ? `${fmt(m / 1000, 2, 'en')} km` : `${fmt(Math.round(m), 0, 'en')} metres`;
}

function zoomForHa(ha) {
  const diameter = 2 * Math.sqrt((ha * 10000) / Math.PI);
  const mppAtZoom0 = 156543.03392 * Math.cos((DEFAULT_MAP_LAT * Math.PI) / 180);
  const zoom = Math.floor(Math.log2((MAP_MIN_WIDTH_PX * mppAtZoom0) / diameter));
  return Math.max(8, Math.min(18, zoom));
}

function quantityPage(lang, ha) {
  const m2 = fmt(ha * 10000, 0, lang);
  const km2 = fmt(ha / 100, 2, lang);
  const ff = fields(ha, lang);
  const ac = acres(ha, lang);
  const n = fmt(ha, 0, lang);
  const examples = COMPARISONS[lang][ha];
  // Side of a square of this area and radius of the circle the tool draws.
  const sideM = Math.sqrt(ha * 10000);
  const radiusM = Math.sqrt((ha * 10000) / Math.PI);
  // Answer-first H1 ("3.000 hectáreas son 30 km²"): km² from 100 ha up, m² below.
  const bigUnit = ha >= 100 ? `${fmt(ha / 100, ha % 100 === 0 ? 0 : 2, lang)} km²` : `${m2} m²`;

  if (lang === 'es') {
    const noun = ha === 1 ? 'hectárea' : 'hectáreas';
    const haLabel = `${n} ${noun}`;
    const subject = ha === 1 ? 'esta hectárea' : `estas ${n} hectáreas`;
    const drawn = ha === 1 ? 'dibujada' : 'dibujadas';
    const examplesBlock = `
      <p>Para hacerte una idea, <b>${haLabel}</b> ocupan más o menos lo mismo que:</p>
      <ul class="examples-list">
${examples.map(e => '        <li>' + e + '</li>').join('\n')}
      </ul>
      <p>Arrastra el mapa hasta tu ciudad y cambia el número de hectáreas para comparar otras superficies al instante.</p>`;
    const intro = `      <p>
        <b>${haLabel} equivalen a ${m2} metros cuadrados</b> (${km2} km²), es decir, aproximadamente
        <b>${ff} campos de fútbol</b>. Pero una cifra así es difícil de imaginar: arrastra el mapa de
        arriba hasta tu ciudad o un sitio que conozcas para ver ${subject} ${drawn} a escala real.
      </p>${examplesBlock}`;
    return {
      key: String(ha), lang, ha,
      title: ha === 1
        ? '¿Cuánto es una hectárea? Tamaño, m² y campos de fútbol | Hectareómetro'
        : `¿Cuánto son ${n} hectáreas? Tamaño en un mapa | Hectareómetro`,
      description: `${haLabel} son ${m2} m² (${km2} km²), unos ${ff} campos de fútbol. Míralo dibujado a escala sobre un mapa real en el Hectareómetro.`,
      h1: ha === 1 ? 'Una hectárea son 10.000 m²' : `${n} hectáreas son ${bigUnit}`,
      h1Html: ha === 1 ? 'Una hectárea son <span class="u">10.000 m²</span>' : `${n} hectáreas son <span class="u">${bigUnit}</span>`,
      sub: UI.es.subHa(lenEs(radiusM), lenEs(sideM)),
      intro,
      question: ha === 1 ? '¿Cuánto es una hectárea?' : `¿Cuánto son ${n} hectáreas?`,
      answer: `${haLabel} son ${m2} metros cuadrados (${km2} km²), aproximadamente ${ff} campos de fútbol.`,
      faqs: [
        {
          q: ha === 1 ? '¿Cuánto es una hectárea?' : `¿Cuánto son ${n} hectáreas?`,
          a: `${haLabel} son ${m2} metros cuadrados (${km2} km²), aproximadamente ${ff} campos de fútbol.`,
        },
        {
          q: `¿Cuántos campos de fútbol caben en ${haLabel}?`,
          a: `Unos ${ff} campos de fútbol reglamentarios. Cada campo mide 105 × 68 metros, unos 7.140 m², es decir, 0,714 hectáreas: una hectárea es más grande que un campo de fútbol, no al revés.`,
        },
        {
          q: `¿Cuánto mide un cuadrado de ${haLabel}?`,
          a: `Un cuadrado de ${haLabel} mide ${lenEs(sideM)} de lado. Dibujado como círculo, que es lo que hace el Hectareómetro, tendría ${lenEs(radiusM)} de radio.`,
        },
      ],
      linkLabel: haLabel,
      presetExtra: ` var PRESET_ZOOM = ${zoomForHa(ha)};`,
    };
  }

  // English
  const noun = ha === 1 ? 'hectare' : 'hectares';
  const haLabel = `${n} ${noun}`;
  const subject = ha === 1 ? 'this hectare' : `these ${n} hectares`;
  const examplesBlock = `
      <p>To picture it, <b>${haLabel}</b> cover roughly the same as:</p>
      <ul class="examples-list">
${examples.map(e => '        <li>' + e + '</li>').join('\n')}
      </ul>
      <p>Drag the map to your city and change the number of hectares to compare other areas instantly.</p>`;
  const intro = `      <p>
        <b>${haLabel} equal ${m2} square metres</b> (${km2} km²) — about <b>${ff} football fields</b>
        or <a href="/en/how-big-is-an-acre/">${ac} acres</a>. But a figure like that is hard to picture: drag the map above to your city or
        a place you know to see ${subject} drawn at real scale.
      </p>${examplesBlock}`;
  return {
    key: String(ha), lang, ha,
    title: ha === 1
      ? 'How big is a hectare? Size in m², acres and football fields | Hectareometer'
      : `How big are ${n} hectares? See it on a map | Hectareometer`,
    description: `${haLabel} are ${m2} m² (${km2} km²), about ${ff} football fields or ${ac} acres. See it drawn to scale on a real map with the Hectareometer.`,
    h1: ha === 1 ? 'A hectare is 10,000 m²' : `${n} hectares are ${bigUnit}`,
    h1Html: ha === 1 ? 'A hectare is <span class="u">10,000 m²</span>' : `${n} hectares are <span class="u">${bigUnit}</span>`,
    sub: UI.en.subHa(lenEn(radiusM), lenEn(sideM)),
    intro,
    question: ha === 1 ? 'How big is a hectare?' : `How big are ${n} hectares?`,
    answer: `${haLabel} are ${m2} square metres (${km2} km²), about ${ff} football fields or ${ac} acres.`,
    faqs: [
      {
        q: ha === 1 ? 'How big is a hectare?' : `How big are ${n} hectares?`,
        a: `${haLabel} are ${m2} square metres (${km2} km²), about ${ff} football fields or ${ac} acres.`,
      },
      {
        q: `How many football fields fit in ${haLabel}?`,
        a: `About ${ff} standard football pitches. Each pitch is 105 × 68 metres, roughly 7,140 m², i.e. 0.714 hectares — so a hectare is bigger than a football pitch, not the other way round.`,
      },
      {
        q: `How big is a square of ${haLabel}?`,
        a: `A square of ${haLabel} measures ${lenEn(sideM)} on each side. Drawn as a circle, which is what the Hectareometer does, it would have a radius of ${lenEn(radiusM)}.`,
      },
    ],
    linkLabel: haLabel,
    presetExtra: ` var PRESET_ZOOM = ${zoomForHa(ha)};`,
  };
}

function comparisonFigure(lang) {
  const ariaLabel = lang === 'es'
    ? 'Comparación a escala de una hectárea (100 × 100 m) y un campo de fútbol (105 × 68 m) superpuestos'
    : 'To-scale comparison of one hectare (100 × 100 m) and a football pitch (105 × 68 m) overlaid';
  const legendHa = lang === 'es' ? '1 hectárea — 100 × 100 m (10.000 m²)' : '1 hectare — 100 × 100 m (10,000 m²)';
  const legendField = lang === 'es' ? 'Campo de fútbol — 105 × 68 m (≈ 7.140 m²)' : 'Football pitch — 105 × 68 m (≈ 7,140 m²)';
  const note = lang === 'es'
    ? 'Ambos dibujados a la misma escala. El campo es algo más largo, pero mucho más estrecho: ocupa solo unos 0,7 de la hectárea.'
    : 'Both drawn at the same scale. The pitch is a little longer but much narrower: it covers only about 0.7 of the hectare.';
  return `      <figure class="ha-vs-field">
        <svg viewBox="0 0 330 316" role="img" xmlns="http://www.w3.org/2000/svg"
             aria-label="${escapeHtml(ariaLabel)}">
          <g transform="translate(8,8)">
            <rect x="0" y="0" width="300" height="300" fill="rgba(43,131,208,0.22)" stroke="#2B83D0" stroke-width="2"/>
            <rect x="0" y="96" width="315" height="204" fill="rgba(37,166,90,0.55)" stroke="#0f7a3d" stroke-width="2"/>
            <line x1="157.5" y1="96" x2="157.5" y2="300" stroke="#ffffff" stroke-width="2"/>
            <circle cx="157.5" cy="198" r="27.45" fill="none" stroke="#ffffff" stroke-width="2"/>
            <circle cx="157.5" cy="198" r="2.5" fill="#ffffff"/>
          </g>
        </svg>
        <figcaption>
          <span class="legend"><span class="swatch swatch-ha"></span> ${legendHa}</span>
          <span class="legend"><span class="swatch swatch-field"></span> ${legendField}</span>
          <span class="note">${note}</span>
        </figcaption>
      </figure>`;
}

function comparisonPage(lang) {
  const figure = comparisonFigure(lang);
  if (lang === 'es') {
    const intro = `      <p>
        Una hectárea equivale a <b>aproximadamente 1,4 campos de fútbol</b>. Un campo reglamentario
        mide unos 105 × 68 metros (alrededor de 7.140 m²), es decir, unas <b>0,7 hectáreas</b>.
        Dicho de otro modo: <b>una hectárea es más grande que un campo de fútbol</b>, no al revés.
      </p>

${figure}

      <p>
        Por eso la frase «ha ardido la superficie de X campos de fútbol» es engañosa: hace que las
        superficies parezcan mayores de lo que son. Cuando se habla de «300 campos de fútbol», en
        realidad equivale a unas 210 hectáreas. Usa el mapa de arriba para verlo a escala real.
      </p>

      <h2>¿De dónde salen las medidas del campo de fútbol?</h2>
      <p>
        Las dimensiones de un campo de fútbol no son fijas. Las define la <b>Regla 1 (El terreno de
        juego)</b> de las <a href="https://www.theifab.com/laws/latest/the-field-of-play/" target="_blank" rel="noopener">Reglas
        de Juego del IFAB</a>, el organismo que —junto con la FIFA— redacta las reglas del fútbol.
        Según la Regla 1:
      </p>
      <blockquote class="rules-quote" cite="https://www.theifab.com/laws/latest/the-field-of-play/">
        <p><b>Partidos normales:</b> longitud (línea de banda) mínimo 90 m (100 yds) – máximo 120 m (130 yds);
        anchura (línea de meta) mínimo 45 m (50 yds) – máximo 90 m (100 yds).</p>
        <p><b>Partidos internacionales:</b> longitud mínimo 100 m (110 yds) – máximo 110 m (120 yds);
        anchura mínimo 64 m (70 yds) – máximo 75 m (80 yds).</p>
        <footer>— IFAB, <cite>Reglas de Juego, Regla 1: El terreno de juego</cite></footer>
      </blockquote>
      <p>
        Para los cálculos de esta página usamos <b>105 × 68 m</b> (7.140 m²), la medida que la
        <b>FIFA recomienda</b> para los estadios de competiciones de élite y la más habitual en los
        grandes campos. Es solo una referencia: como ves en las reglas, un campo puede ser bastante
        más grande o más pequeño.
      </p>`;
    return {
      key: 'comparison', lang, ha: 1,
      title: '¿A cuántos campos de fútbol equivale una hectárea? | Hectareómetro',
      description: 'Una hectárea equivale a unos 1,4 campos de fútbol (un campo mide ~0,7 ha). Míralo dibujado a escala sobre un mapa real en el Hectareómetro.',
      h1: '¿A cuántos campos de fútbol equivale una hectárea?',
      intro,
      question: '¿A cuántos campos de fútbol equivale una hectárea?',
      answer: 'Una hectárea equivale a unos 1,4 campos de fútbol. Un campo reglamentario (~105 × 68 m, unos 7.140 m²) ocupa alrededor de 0,7 hectáreas.',
      faqs: [
        {
          q: '¿A cuántos campos de fútbol equivale una hectárea?',
          a: 'Una hectárea equivale a unos 1,4 campos de fútbol. Un campo reglamentario (~105 × 68 m, unos 7.140 m²) ocupa alrededor de 0,7 hectáreas.',
        },
        {
          q: '¿Cuántas hectáreas mide un campo de fútbol?',
          a: 'Un campo de 105 × 68 metros ocupa 7.140 m², es decir, 0,714 hectáreas: algo menos de tres cuartos de hectárea.',
        },
        {
          q: '¿Cuánto mide una hectárea?',
          a: 'Una hectárea son 10.000 metros cuadrados: un cuadrado de 100 × 100 metros. Cien hectáreas son un kilómetro cuadrado.',
        },
        {
          q: '¿Por qué se miden los incendios en campos de fútbol?',
          a: 'Porque es una imagen conocida, pero engaña: al ser el campo más pequeño que la hectárea, el número de campos siempre sale mayor y la superficie parece más grande de lo que es. 300 campos de fútbol son solo unas 210 hectáreas.',
        },
        {
          q: '¿Cuántos campos de fútbol ocupa una planta solar?',
          a: 'Una macroplanta fotovoltaica de las que se tramitan hoy en España ocupa entre 200 y 350 hectáreas, es decir, entre 280 y 490 campos de fútbol. Las 275 hectáreas de la planta de Haza del Sol, en Guadalajara, son unos 385 campos.',
        },
      ],
      linkLabel: 'Hectárea vs campo de fútbol',
    };
  }

  // English
  const intro = `      <p>
        A hectare is about <b>1.4 football fields</b>. A standard pitch measures roughly 105 × 68 metres
        (around 7,140 m²), which is about <b>0.7 hectares</b>. In other words: <b>a hectare is bigger
        than a football pitch</b>, not the other way round.
      </p>

${figure}

      <p>
        That is why the phrase "an area of X football fields burned down" is misleading: it makes
        surfaces look bigger than they are. When people say "300 football fields", it is really about
        210 hectares. Use the map above to see it at real scale.
      </p>

      <h2>Where do the football-pitch dimensions come from?</h2>
      <p>
        The dimensions of a football pitch are not fixed. They are set by <b>Law 1 (The Field of Play)</b>
        of the <a href="https://www.theifab.com/laws/latest/the-field-of-play/" target="_blank" rel="noopener">IFAB
        Laws of the Game</a>, the body that — together with FIFA — writes the rules of football.
        According to Law 1:
      </p>
      <blockquote class="rules-quote" cite="https://www.theifab.com/laws/latest/the-field-of-play/">
        <p><b>Normal matches:</b> length (touchline) minimum 90 m (100 yds) – maximum 120 m (130 yds);
        width (goal line) minimum 45 m (50 yds) – maximum 90 m (100 yds).</p>
        <p><b>International matches:</b> length minimum 100 m (110 yds) – maximum 110 m (120 yds);
        width minimum 64 m (70 yds) – maximum 75 m (80 yds).</p>
        <footer>— IFAB, <cite>Laws of the Game, Law 1: The Field of Play</cite></footer>
      </blockquote>
      <p>
        For the maths on this page we use <b>105 × 68 m</b> (7,140 m²), the size <b>FIFA recommends</b>
        for elite-competition stadiums and the most common one at big grounds. It is only a reference:
        as the rules show, a pitch can be quite a bit larger or smaller.
      </p>`;
  return {
    key: 'comparison', lang, ha: 1,
    title: 'How many football fields is a hectare? | Hectareometer',
    description: 'A hectare is about 1.4 football fields (a pitch is ~0.7 ha). See it drawn to scale on a real map with the Hectareometer.',
    h1: 'How many football fields is a hectare?',
    intro,
    question: 'How many football fields is a hectare?',
    answer: 'A hectare is about 1.4 football fields. A standard pitch (~105 × 68 m, about 7,140 m²) covers roughly 0.7 hectares.',
    faqs: [
      {
        q: 'How many football fields is a hectare?',
        a: 'A hectare is about 1.4 football fields. A standard pitch (~105 × 68 m, about 7,140 m²) covers roughly 0.7 hectares.',
      },
      {
        q: 'How many hectares is a football pitch?',
        a: 'A 105 × 68 metre pitch covers 7,140 m², i.e. 0.714 hectares — a little under three quarters of a hectare.',
      },
      {
        q: 'How big is a hectare?',
        a: 'A hectare is 10,000 square metres: a square of 100 × 100 metres. One hundred hectares make a square kilometre, and a hectare is about 2.47 acres.',
      },
      {
        q: 'Why are wildfires measured in football fields?',
        a: 'Because it is a familiar image, but it misleads: as a pitch is smaller than a hectare, the number of pitches always comes out larger and the area sounds bigger than it is. 300 football fields are only about 210 hectares.',
      },
    ],
    linkLabel: 'Hectare vs football field',
  };
}

function buildPage(lang, key) {
  return key === 'comparison' ? comparisonPage(lang) : quantityPage(lang, Number(key));
}

// ---- editorial articles (Spanish-only) ------------------------------------

const EPDATA_URL = 'https://www.epdata.es/hectareas-quemadas-incendios-forestales-espana/d04011b5-4a23-4425-ad44-fb2623305f88';
const MADRID = { lat: 40.418284251687076, lon: -3.6874296855236155 };

// Superficie forestal quemada por año en España. Fuente: Ministerio de
// Agricultura y Pesca, Alimentación y Medio Ambiente, serie recopilada por
// EpData (EPDATA_URL). `towns` son términos municipales españoles (superficie
// en km²; 1 km² = 100 ha) cuya suma se aproxima a lo quemado ese año.
const BURNED_BY_YEAR = [
  { year: 2020, ha: 69706.50, towns: 'Madrid + Alcalá de Henares (692 km²)' },
  { year: 2021, ha: 92251.45, towns: 'Cuenca (911 km²)' },
  { year: 2022, ha: 263218.83, towns: 'Cáceres + Murcia (2.632 km²)' },
  { year: 2023, ha: 89135.67, towns: 'Murcia (882 km²)' },
  { year: 2024, ha: 47711.13, towns: 'Alcañiz (472 km²)' },
  { year: 2025, ha: 354793.50, towns: 'Cáceres + Jerez de la Frontera + Ejea de los Caballeros (3.548 km²)' },
];
const TOTAL_TOWNS = 'Cáceres + Lorca + Badajoz + Córdoba + Jerez de la Frontera + Albacete + Antequera (9.184 km²)';

// Récords de la serie histórica completa (1961-2025), citados en el texto.
const BURNED_1985 = 484475.20; // el año con más superficie quemada de la serie
const BURNED_1994 = 437602.50; // el segundo peor, referencia habitual

// Link to the tool with the circle centred on Madrid, zoomed out enough for
// the whole circle to fit in the viewport.
function madridMapUrl(ha) {
  const zoom = ha > 500000 ? 8 : ha > 150000 ? 9 : 10;
  return `${BASE_URL}/?ha=${Math.round(ha)}&lat=${MADRID.lat}&lon=${MADRID.lon}&z=${zoom}`;
}

function burnedAreaArticle() {
  const total = BURNED_BY_YEAR.reduce((sum, r) => sum + r.ha, 0);
  const totalLabel = fmt(Math.round(total), 0);
  const byYear = {};
  BURNED_BY_YEAR.forEach(r => { byYear[r.year] = r.ha; });
  const rows = BURNED_BY_YEAR.map(r =>
    `          <tr><td>${r.year}</td><td><a href="${madridMapUrl(r.ha)}">${fmt(r.ha, 2)} ha</a></td><td>≈ ${r.towns}</td></tr>`
  ).join('\n');
  const intro = `      <p>
        Entre 2020 y 2025 han ardido en España
        <b><a href="${madridMapUrl(total)}">${totalLabel} hectáreas</a></b> en incendios forestales.
        Es una cifra tan grande que cuesta imaginarla: equivale a 9.168 km², más que
        toda la Comunidad de Madrid (unas 802.800 ha) y cerca de 1,3 millones de campos de fútbol.
        Pincha en el enlace para ver esa superficie dibujada como un círculo con centro en Madrid,
        y arrastra después el mapa hasta tu ciudad para verla sobre un lugar que conozcas.
      </p>
      <p>
        No todos los años son iguales. <b>2025 fue con diferencia el peor año del periodo</b>, con
        <a href="${madridMapUrl(byYear[2025])}">casi 355.000 hectáreas quemadas</a>, el dato anual
        más alto en España desde 1994, cuando ardieron
        <a href="${madridMapUrl(BURNED_1994)}">437.602 hectáreas</a>. Le sigue 2022, con
        <a href="${madridMapUrl(byYear[2022])}">más de 263.000 hectáreas</a>. En el otro extremo,
        2024 fue el año más benigno, con <a href="${madridMapUrl(byYear[2024])}">menos de 48.000</a>.
      </p>
      <p>
        Mirando la serie histórica completa, que arranca en 1961, el peor año del que tenemos datos
        sigue siendo <b>1985</b>: aquel año ardieron
        <a href="${madridMapUrl(BURNED_1985)}">484.475 hectáreas</a>, más de la mitad de todo lo
        quemado entre 2020 y 2025 junto.
      </p>

      <h2>Hectáreas quemadas por año en España (2020-2025)</h2>
      <p>Pincha en cualquier cifra para verla dibujada a escala sobre el mapa, con centro en Madrid:</p>
      <table class="equiv-table equiv-table-wide">
        <thead><tr><th>Año</th><th>Hectáreas quemadas</th><th>Municipios con esta superficie</th></tr></thead>
        <tbody>
${rows}
          <tr><td><b>Total 2020-2025</b></td><td><b><a href="${madridMapUrl(total)}">${fmt(total, 2)} ha</a></b></td><td>≈ ${TOTAL_TOWNS}</td></tr>
        </tbody>
      </table>
      <p>
        La tercera columna compara cada año con la superficie del término municipal de municipios
        españoles (1 km² son 100 hectáreas): por ejemplo, solo lo quemado en 2022 equivale a los
        términos municipales de Cáceres y Murcia juntos.
      </p>
      <p>
        Como ves, estos símiles son difíciles de visualizar en la cabeza, ¿verdad? Pues por eso
        creamos el Hectareómetro: dibuja el círculo, llévalo encima de tu casa y verás cómo se te
        hace más fácil.
      </p>

      <h2>¿De dónde salen los datos?</h2>
      <p>
        Los datos de superficie forestal quemada proceden de las estadísticas del Ministerio de
        Agricultura y Pesca, Alimentación y Medio Ambiente.
        <a href="${EPDATA_URL}" target="_blank" rel="noopener">Gracias al equipo de EpData por
        recolectar estos datos</a>.
      </p>

      <h2>Preguntas frecuentes</h2>
      <dl class="faq">
        <dt>¿Cuántas hectáreas se han quemado en España en incendios forestales entre 2020 y 2025?</dt>
        <dd>Unas <b><a href="${madridMapUrl(total)}">${totalLabel} hectáreas</a></b> (9.168 km², más
          que toda la Comunidad de Madrid). El peor año del periodo fue 2025, con casi 355.000
          hectáreas, el dato más alto desde 1994; el récord de la serie histórica (1961-2025) sigue
          siendo 1985, con 484.475 hectáreas.</dd>

        <dt>¿Cuál fue el peor año de incendios en España?</dt>
        <dd>1985, con <a href="${madridMapUrl(BURNED_1985)}">484.475 hectáreas</a> quemadas: el
          máximo de la serie histórica, que arranca en 1961. Le sigue 1994, con
          <a href="${madridMapUrl(BURNED_1994)}">437.602 hectáreas</a>.</dd>

        <dt>¿Cuántas hectáreas ardieron en España en 2025?</dt>
        <dd><a href="${madridMapUrl(byYear[2025])}">${fmt(Math.round(byYear[2025]), 0)} hectáreas</a>,
          casi 355.000: el peor año desde 1994 y más de un tercio de todo lo quemado entre 2020
          y 2025.</dd>

        <dt>¿Cuánto es una hectárea quemada?</dt>
        <dd>Una <a href="/">hectárea</a> son 10.000 metros cuadrados: un cuadrado de
          100 × 100 metros, o algo más de <a href="/hectarea-campo-de-futbol/">un campo de fútbol</a>.
          Cien hectáreas son un kilómetro cuadrado.</dd>

        <dt>¿De dónde salen los datos de superficie quemada?</dt>
        <dd>De las estadísticas del Ministerio de Agricultura, Pesca y Alimentación, en la serie
          recopilada por EpData. Son hectáreas de superficie forestal quemada, sumando arbolado y
          matorral.</dd>
      </dl>
      <p>
        ¿Quieres ver otras superficies a escala? Compara
        <a href="/hectarea-campo-de-futbol/">una hectárea con un campo de fútbol</a>, mira
        <a href="/las-dimensiones-del-eclipse/">cuánta España tapó la sombra del eclipse</a> o
        <a href="/cuanto-ocupan-centros-datos-aws-aragon/">cuánto ocupan los centros de datos de AWS
        en Aragón</a>. Y si prefieres dibujar tú, tienes
        <a href="/medir-superficie/">medir una superficie</a> y el
        <a href="/">Hectareómetro</a>.
      </p>`;
  return {
    key: 'burned-area-spain', lang: 'es', ha: Math.round(total),
    // modified bumped on 2026-08-13: the article gained its FAQ section and a
    // closing block of internal links.
    family: 'hectareas', published: '2026-07-09', modified: '2026-08-13',
    slug: 'hectareas-quemadas-incendios-espana',
    path: '/hectareas-quemadas-incendios-espana/',
    presetExtra: ` var PRESET_ZOOM = 8; var PRESET_LAT = ${MADRID.lat}; var PRESET_LON = ${MADRID.lon};`,
    title: 'Hectáreas quemadas en incendios forestales en España (2020-2025) | Hectareómetro',
    description: `Entre 2020 y 2025 ardieron en España ${totalLabel} hectáreas en incendios forestales, más que toda la Comunidad de Madrid. Míralo dibujado a escala sobre un mapa real.`,
    h1: '¿Cuánta superficie se ha quemado en España en incendios forestales?',
    intro,
    question: '¿Cuántas hectáreas se han quemado en España en incendios forestales entre 2020 y 2025?',
    answer: `Entre 2020 y 2025 se quemaron unas ${totalLabel} hectáreas en incendios forestales en España (9.168 km², más que la superficie de la Comunidad de Madrid). El peor año del periodo fue 2025, con casi 355.000 hectáreas, el dato más alto desde 1994; el récord de la serie histórica (1961-2025) sigue siendo de 1985, con 484.475 hectáreas.`,
    faqs: [
      { q: '¿Cuántas hectáreas se han quemado en España en incendios forestales entre 2020 y 2025?', a: `Unas ${totalLabel} hectáreas (9.168 km², más que toda la Comunidad de Madrid). El peor año del periodo fue 2025, con casi 355.000 hectáreas, el dato más alto desde 1994; el récord de la serie histórica (1961-2025) sigue siendo 1985, con 484.475 hectáreas.` },
      { q: '¿Cuál fue el peor año de incendios en España?', a: '1985, con 484.475 hectáreas quemadas: el máximo de la serie histórica, que arranca en 1961. Le sigue 1994, con 437.602 hectáreas.' },
      { q: '¿Cuántas hectáreas ardieron en España en 2025?', a: `${fmt(Math.round(byYear[2025]), 0)} hectáreas, casi 355.000: el peor año desde 1994 y más de un tercio de todo lo quemado entre 2020 y 2025.` },
      { q: '¿Cuánto es una hectárea quemada?', a: 'Una hectárea son 10.000 metros cuadrados: un cuadrado de 100 × 100 metros, o algo más de un campo de fútbol. Cien hectáreas son un kilómetro cuadrado.' },
      { q: '¿De dónde salen los datos de superficie quemada?', a: 'De las estadísticas del Ministerio de Agricultura, Pesca y Alimentación, en la serie recopilada por EpData. Son hectáreas de superficie forestal quemada, sumando arbolado y matorral.' },
    ],
    linkLabel: 'Hectáreas quemadas en incendios en España (2020-2025)',
  };
}

// ¿Cuánto ocupan los centros de datos de AWS en Aragón? Editorial es-only
// (familia hectáreas). Cifras validadas vía web el 2026-07-24:
//   - Superficie ~800 ha; 30 edificios de centros de datos, 10 subestaciones
//     eléctricas y 12 edificios auxiliares, en 11 campus repartidos por las tres
//     provincias aragonesas. eldiario.es (30 edificios / 10 subestaciones):
//     https://www.eldiario.es/aragon/economia/expansion-amazon-aragon-incluye-30-edificios-centros-datos-10-subestaciones_1_13131240.html
//   - Inversión 33.700 M€ hasta 2035; ~29.900 empleos/año y 31.700 M€ al PIB
//     nacional (estimaciones del propio AWS). Plan de Interés General de Aragón
//     (PIGA): https://www.aragon.es/-/expansion-aws-aragon
//   - Energía: la ampliación sumará más de 10.800 GWh/año, más que todo el
//     consumo eléctrico actual de Aragón.
//   - Agua: los centros de datos de Amazon en Aragón emplearon unos 68 millones
//     de litros en 2025 (El Economista):
//     https://www.eleconomista.es/tecnologia/noticias/13965821/06/26/los-centros-de-datos-de-amazon-en-aragon-emplearon-68-millones-de-litros-de-agua.html
//     El permiso original contemplaba 36,4 M L/año por centro y la empresa pidió
//     subir a 53,9 M L/año (+48 %); ~90 % del año se refrigera con aire (free
//     cooling) y solo con calor extremo se usa refrigeración evaporativa (agua).
//   - Litigio: Ecologistas en Acción Aragón promueve el primer litigio contra
//     un centro de datos en España, contra el PIGA. Climática:
//     https://climatica.coop/aragon-primer-litigio-centros-de-datos-espana-amazon/
const AWS_ARAGON = {
  ha: 800,
  investMeur: 33700,
  jobs: 29900,
  gwhYear: 10800,
  water2025L: 68000000,
  waterPermitPerCenterL: 36400000,
  waterRequestedPerCenterL: 53900000,
};

function awsAragonArticle() {
  const a = AWS_ARAGON;
  const ELDIARIO_URL = 'https://www.eldiario.es/aragon/economia/expansion-amazon-aragon-incluye-30-edificios-centros-datos-10-subestaciones_1_13131240.html';
  const PIGA_URL = 'https://www.aragon.es/-/expansion-aws-aragon';
  const ECONOMISTA_URL = 'https://www.eleconomista.es/tecnologia/noticias/13965821/06/26/los-centros-de-datos-de-amazon-en-aragon-emplearon-68-millones-de-litros-de-agua.html';
  const CLIMATICA_URL = 'https://climatica.coop/aragon-primer-litigio-centros-de-datos-espana-amazon/';
  // Circle of 800 ha (8 km²) centred on Zaragoza, zoomed so it fits.
  const mapUrl = `/?ha=${a.ha}&lat=41.6488&lon=-0.8891&z=13`;
  // es-ES leaves 4-digit numbers ungrouped ("1120"); force the thousands dot.
  const fmtG = n => n.toLocaleString('es-ES', { useGrouping: 'always', maximumFractionDigits: 0 });
  const pitchesLabel = fmtG(Math.round(a.ha / 0.714)); // 1.120 (FIFA pitch ≈ 0,714 ha)
  const pools = Math.round(a.water2025L / 2500000); // piscinas olímpicas
  const investLabel = fmt(a.investMeur, 0); // 33.700
  const jobsLabel = fmt(a.jobs, 0);
  const gwhLabel = fmt(a.gwhYear, 0);
  const water2025Label = fmt(a.water2025L, 0);
  const intro = `      <p>
        Amazon Web Services (AWS) está construyendo en Aragón una de las mayores concentraciones de
        centros de datos de Europa: <b>${investLabel} millones de euros</b> de inversión hasta 2035 y unas
        <b><a href="${mapUrl}">${a.ha} hectáreas</a></b> de suelo ocupado, repartidas en 11 campus por las
        tres provincias (Zaragoza, Huesca y Teruel). Pincha en el enlace para ver esas 800 hectáreas
        dibujadas como un círculo sobre Zaragoza, y arrastra el mapa hasta tu ciudad para hacerte una idea.
      </p>
      <p>
        Ochocientas hectáreas son <b>8 km²</b>: alrededor de <b>${pitchesLabel} campos de fútbol</b>
        (cada uno, <a href="/hectarea-campo-de-futbol/">unas 0,7 hectáreas</a>) o más de seis veces el
        parque del Retiro de Madrid. Es la huella de una infraestructura que, sobre el papel, apenas se ve
        —naves bajas y subestaciones—, pero que en el territorio pesa tanto por el suelo que ocupa como por
        el agua y la electricidad que consume.
      </p>

      <h2>800 hectáreas de centros de datos: cuánto es eso</h2>
      <p>Lo que el <a href="${PIGA_URL}" target="_blank" rel="noopener">Plan de Interés General de Aragón</a>
        autoriza a AWS, en cifras:</p>
      <table class="equiv-table">
        <thead><tr><th>La expansión de AWS en Aragón…</th><th>Cifra</th></tr></thead>
        <tbody>
          <tr><td>Superficie ocupada</td><td><a href="${mapUrl}">≈ ${a.ha} hectáreas</a> (8 km²)</td></tr>
          <tr><td>En campos de fútbol</td><td>unos ${pitchesLabel}</td></tr>
          <tr><td>Edificios de centros de datos</td><td>30</td></tr>
          <tr><td>Subestaciones eléctricas</td><td>10</td></tr>
          <tr><td>Inversión hasta 2035</td><td>${investLabel} millones de euros</td></tr>
          <tr><td>Empleo estimado (dato de AWS)</td><td>~${jobsLabel} puestos al año</td></tr>
        </tbody>
      </table>
      <p>
        Las cifras de infraestructura proceden del expediente del PIGA y de la información publicada por
        <a href="${ELDIARIO_URL}" target="_blank" rel="noopener">eldiario.es</a>; las de empleo e inversión
        son estimaciones del propio Amazon.
      </p>

      <h2>El otro coste: agua y electricidad</h2>
      <p>
        Un centro de datos no solo ocupa suelo: para enfriar los servidores gasta <b>agua</b> y para
        alimentarlos, <b>electricidad</b>. En 2025 los centros de datos de Amazon en Aragón emplearon unos
        <b><a href="/litros/?l=${a.water2025L}">${water2025Label} litros de agua</a></b> —el equivalente a unas
        ${pools} <a href="/cuantos-litros-piscina-olimpica/">piscinas olímpicas</a>—, según
        <a href="${ECONOMISTA_URL}" target="_blank" rel="noopener">El Economista</a>. Buena parte del año la
        refrigeración se hace solo con aire; el agua entra sobre todo en los días de calor extremo, cuando
        más escasea. El permiso original preveía 36,4 millones de litros al año por centro y la empresa ha
        pedido elevarlo a 53,9 millones (un 48 % más) por los veranos cada vez más cálidos.
      </p>
      <p>
        En electricidad, la ampliación sumará más de <b>${gwhLabel} GWh al año</b>: más que <b>todo el consumo
        eléctrico actual de Aragón</b>. De ahí que el proyecto reavive el debate sobre si hay capacidad
        renovable suficiente y sobre qué otros usos —o industrias— quedan desplazados.
      </p>

      <h2>La polémica: el primer litigio contra un centro de datos en España</h2>
      <p>
        La escala del plan ha abierto la <b>primera batalla judicial contra los centros de datos en España</b>.
        Ecologistas en Acción Aragón ha promovido un
        <a href="${CLIMATICA_URL}" target="_blank" rel="noopener">litigio contra el PIGA</a> que autoriza las
        ampliaciones de AWS, denunciando un modelo de expansión que, dicen, «secuestra el agua, la energía y el
        futuro» de la comunidad. El proyecto, a la vez, es presentado por el Gobierno de Aragón y por Amazon
        como una palanca de inversión y empleo. Dibujar sus 800 hectáreas ayuda a poner en perspectiva de qué
        tamaño de infraestructura estamos hablando.
      </p>

      <h2>Preguntas frecuentes</h2>
      <dl class="faq">
        <dt>¿Cuántas hectáreas ocuparán los centros de datos de AWS en Aragón?</dt>
        <dd>Unas <b>800 hectáreas</b> (8 km²), repartidas en 11 campus por las tres provincias aragonesas,
          con 30 edificios de centros de datos y 10 subestaciones eléctricas. Equivale a unos
          ${pitchesLabel} campos de fútbol.</dd>

        <dt>¿Cuánto va a invertir Amazon en Aragón?</dt>
        <dd>AWS ha anunciado una inversión de <b>${investLabel} millones de euros</b> hasta 2035, con una
          estimación de unos ${jobsLabel} empleos al año (dato de la propia empresa).</dd>

        <dt>¿Cuánta agua consume un centro de datos de Amazon en Aragón?</dt>
        <dd>En 2025, los centros de datos de Amazon en Aragón emplearon unos <b>68 millones de litros</b> de
          agua (unas ${pools} piscinas olímpicas). El permiso contempla 36,4 millones de litros al año por
          centro, y la empresa ha pedido subirlo a 53,9 millones.</dd>

        <dt>¿Cuánta electricidad consumirán?</dt>
        <dd>La ampliación sumará más de <b>10.800 GWh al año</b>, más que todo el consumo eléctrico actual de
          Aragón.</dd>
      </dl>
      <p>
        ¿Quieres ver otras superficies a escala? Prueba el <a href="/">Hectareómetro</a>, compara
        <a href="/hectarea-campo-de-futbol/">una hectárea con un campo de fútbol</a> o mira
        <a href="/hectareas-quemadas-incendios-espana/">cuánta superficie arde en los incendios de España</a>.
        Y si te interesa el agua, tienes la <a href="/litros/">herramienta de litros</a> y
        <a href="/cuanto-es-un-hectometro-cubico/">qué es un hectómetro cúbico</a>.
      </p>`;
  return {
    key: 'aws-aragon-data-centers', lang: 'es', ha: a.ha,
    family: 'hectareas', published: '2026-07-24', modified: '2026-07-24',
    slug: 'cuanto-ocupan-centros-datos-aws-aragon',
    path: '/cuanto-ocupan-centros-datos-aws-aragon/',
    presetExtra: ' var PRESET_ZOOM = 13; var PRESET_LAT = 41.6488; var PRESET_LON = -0.8891;',
    title: '¿Cuánto ocupan los centros de datos de AWS (Amazon) en Aragón? | Hectareómetro',
    description: `Amazon (AWS) invertirá ${investLabel} millones y ocupará unas 800 hectáreas con sus centros de datos en Aragón: unos ${pitchesLabel} campos de fútbol. Míralo dibujado a escala, con su consumo de agua y electricidad.`,
    h1: '¿Cuánta superficie ocupan los centros de datos de AWS en Aragón?',
    intro,
    question: '¿Cuántas hectáreas ocupan los centros de datos de AWS en Aragón?',
    answer: `Los centros de datos de AWS (Amazon) en Aragón ocuparán unas 800 hectáreas (8 km², unos ${pitchesLabel} campos de fútbol), repartidas en 11 campus por las tres provincias, con una inversión de ${investLabel} millones de euros hasta 2035.`,
    faqs: [
      { q: '¿Cuántas hectáreas ocuparán los centros de datos de AWS en Aragón?', a: `Unas 800 hectáreas (8 km²), repartidas en 11 campus por las tres provincias aragonesas, con 30 edificios de centros de datos y 10 subestaciones eléctricas. Equivale a unos ${pitchesLabel} campos de fútbol.` },
      { q: '¿Cuánto va a invertir Amazon en Aragón?', a: `AWS ha anunciado una inversión de ${investLabel} millones de euros hasta 2035, con una estimación de unos ${jobsLabel} empleos al año (dato de la propia empresa).` },
      { q: '¿Cuánta agua consume un centro de datos de Amazon en Aragón?', a: `En 2025, los centros de datos de Amazon en Aragón emplearon unos 68 millones de litros de agua (unas ${pools} piscinas olímpicas). El permiso contempla 36,4 millones de litros al año por centro, y la empresa ha pedido subirlo a 53,9 millones.` },
      { q: '¿Cuánta electricidad consumirán?', a: 'La ampliación sumará más de 10.800 GWh al año, más que todo el consumo eléctrico actual de Aragón.' },
    ],
    linkLabel: 'Centros de datos de AWS en Aragón',
  };
}

// ---- Las dimensiones del eclipse (12 de agosto de 2026) --------------------
//
// Editorial data for the eclipse article. Spanish-only (the framing is the band
// over Spain). Everything below is either quoted from a primary source or
// computed here from primary-source geometry; nothing is copied from press.
//
// PRIMARY SOURCES
// · Path of the umbra (northern limit, southern limit, central line) and, for
//   each instant, path width, Sun altitude and central duration: NASA/Fred
//   Espenak, "Path of the Total Solar Eclipse of 2026 Aug 12".
//   https://eclipse.gsfc.nasa.gov/SEpath/SEpath2001/SE2026Aug12Tpath.html
//   Central line fixes over Spain (UT → local = UT+2):
//     18:26  44 42.8N  8 23.9W   width 311 km  Sun 13°  1m53.0s
//     18:28  43 22.3N  6 11.3W   width 304 km  Sun 10°  1m49.3s
//     18:30  41 49.0N  3 11.1W   width 294 km  Sun  8°  1m44.6s
//     18:32  39 24.5N  2 57.0E   width 270 km  Sun  2°  1m35.8s
// · Local circumstances, cities and Sun altitudes over Spain: IGN,
//   https://eclipses.ign.es/eclipse-total-sol-de-12-de-agosto-2026.html
//   (A Coruña: totality 76 s with the Sun at 12°; the central line passes by
//   Avilés, Oviedo, Aranda de Duero, Soria, Peñíscola and Palma de Mallorca).
// · Longest totality in Spain, 1m50s near Luarca (Asturias); the central line
//   runs Luarca → Peñíscola: https://es.wikipedia.org/wiki/Eclipse_solar_del_12_de_agosto_de_2026
//
// COMPUTED HERE (not taken from anyone)
// · Darkened area: NASA's northern and southern limit polylines were closed
//   into a corridor polygon, projected to a Lambert azimuthal EQUAL-AREA
//   projection centred on Spain, and intersected with the geometry of the 52
//   Spanish provinces on a 1,5 km grid. Accuracy check: the same provinces sum
//   to 505.684 km², against the official 505.990 km² — a 0,06 % error.
//   Result: 201.323 km² = 20.132.325 ha of Spanish land inside the band, 39,8 %
//   of the country, across 31 provinces, 11 of them completely inside.
// · Umbra ground speed, from the central-line fixes above (haversine / 120 s):
//   18:26→18:28  231 km → 6.936 km/h · 18:28→18:30  301 km → 9.016 km/h ·
//   18:30→18:32  583 km → 17.484 km/h. Crossing Luarca (20:27:37 local) to
//   Peñíscola (20:31:09), 680 km in 3 min 33 s → 11.512 km/h average.
// · Margins of the cities left out, as the distance to the nearest limit:
//   Madrid 11 km (southern edge), Pamplona 11 km (northern), Barcelona 31 km,
//   San Sebastián 42 km, Salamanca 45 km, Toledo 78 km.
// · Scale model of the 400 rule: Moon = a 24 cm basketball → scale 1:14.478.333
//   → Moon at 26,6 m and Sun a 96 m sphere at 10,3 km.
const ECLIPSE_2026 = {
  ha: 20132325,            // Spanish land inside the band of totality
  km2: 201323,
  pctSpain: 39.8,
  provinces: 31,
  wholeProvinces: ['León', 'Teruel', 'Burgos', 'Asturias', 'Soria', 'Palencia',
    'Castellón', 'Cantabria', 'La Rioja', 'Baleares', 'Álava'],
  widthKm: 294,            // path width over the middle of Spain (18:30 UT)
  crossKm: 680,            // Luarca → Peñíscola along the central line
  crossSeconds: 213,
  speedIn: 6936,           // km/h entering over Asturias
  speedMid: 9016,          // km/h over Castilla y León / Aragón
  speedOut: 17484,         // km/h leaving over the Mediterranean
};

function eclipseArticle() {
  const e = ECLIPSE_2026;
  const NASA_URL = 'https://eclipse.gsfc.nasa.gov/SEpath/SEpath2001/SE2026Aug12Tpath.html';
  const IGN_URL = 'https://eclipses.ign.es/eclipse-total-sol-de-12-de-agosto-2026.html';
  const CIENCIA_URL = 'https://www.ciencia.gob.es/Noticias/2026/agosto/manana-eclipse-total-sol-Peninsula-Iberica.html';
  // The band drawn as an equivalent circle (253 km of radius) over the peninsula.
  const mapUrl = `/?ha=${e.ha}&lat=41.6&lon=-3.2&z=6`;
  const dist = (d, lat, lon, z) => `/distancias/?d=${d}&u=km&lat=${lat}&lon=${lon}&z=${z}`;
  // es-ES leaves 4-digit numbers ungrouped ("6936"); force the thousands dot.
  const fmtG = n => n.toLocaleString('es-ES', { useGrouping: 'always', maximumFractionDigits: 0 });
  const haLabel = fmt(e.ha, 0);                    // 20.132.325
  const km2Label = fmt(e.km2, 0);                  // 201.323
  const pitchesLabel = fmt(Math.round(e.ha / 0.714), 0); // 28.196.534
  const burnedTimes = Math.round(e.ha / 916817);   // 22
  const intro = `      <p>
        El <b>12 de agosto de 2026</b>, a las ocho y media de la tarde, la sombra de la Luna entró en
        España por la costa de Asturias y salió al Mediterráneo tres minutos y medio después. Era el
        primer eclipse solar total sobre la Península en <b>114 años</b>
        (<a href="${CIENCIA_URL}" target="_blank" rel="noopener">el anterior fue en 1912</a>), y
        durante unos noventa segundos una franja entera del país se quedó a oscuras con el Sol todavía
        en el cielo.
      </p>
      <p>
        Ya se ha contado el asombro. Aquí vamos a contar <b>las medidas</b>: cuánta superficie de
        España cabía dentro de esa sombra, a qué velocidad iba y por qué un disco de 1,4 millones de
        kilómetros tapa exactamente a otro de 3.475. Porque un eclipse, además de bonito, es un
        problema de escalas —y eso es lo que sabemos dibujar.
      </p>
      <p>
        Empecemos por el titular: la franja de totalidad cubrió
        <b><a href="${mapUrl}">${haLabel} hectáreas</a></b> de territorio español. El círculo del mapa
        de arriba tiene exactamente esa superficie.
      </p>

      <h2>La franja a oscuras: ${haLabel} hectáreas</h2>
      <p>
        La <b>franja de totalidad</b> —la única zona donde el Sol se tapa del todo— fue una cinta de
        unos <b>${e.widthKm} kilómetros de ancho</b> que cruzó la Península en diagonal, de Luarca a
        Peñíscola, y siguió hasta Baleares. Fuera de ella, el resto del país vio un eclipse parcial,
        que no es lo mismo ni de lejos: basta que asome un 1 % del Sol para que no anochezca.
      </p>
      <p>
        ¿Cuánta España quedó dentro? Para responderlo hemos cruzado los <b>límites norte y sur de la
        franja publicados por la NASA</b>
        (<a href="${NASA_URL}" target="_blank" rel="noopener">tablas de F. Espenak</a>) con la
        geometría real de las 52 provincias españolas, sobre una malla de 1,5 km y en una proyección
        de áreas iguales. El resultado:
      </p>
      <table class="equiv-table">
        <thead><tr><th>La franja de totalidad sobre España</th><th>Cuánto es</th></tr></thead>
        <tbody>
          <tr><td>Superficie de territorio español dentro de la franja</td><td><b><a href="${mapUrl}">${haLabel} ha</a></b> (${km2Label} km²)</td></tr>
          <tr><td>Porcentaje de España</td><td><b>${String(e.pctSpain).replace('.', ',')} %</b> del país</td></tr>
          <tr><td>Provincias tocadas</td><td>${e.provinces}, de ellas ${e.wholeProvinces.length} enteras</td></tr>
          <tr><td>En campos de fútbol</td><td>unos <a href="/hectarea-campo-de-futbol/">${pitchesLabel}</a></td></tr>
          <tr><td>Comparada con Castilla y León</td><td>2,1 veces</td></tr>
          <tr><td>Comparada con lo quemado en incendios entre 2020 y 2025</td><td><a href="/hectareas-quemadas-incendios-espana/">${burnedTimes} veces</a></td></tr>
        </tbody>
      </table>
      <p>
        Veinte millones de hectáreas es una cifra que no significa nada hasta que se dibuja. Por eso el
        mapa de arriba pinta un círculo de esa misma superficie: <b>253 kilómetros de radio</b>, más de
        medio millar de kilómetros de punta a punta. Es
        <a href="/200000-hectareas/">cien veces</a> la mayor de nuestras páginas de cantidad. Arrástralo
        sobre tu comunidad y verás lo que significa que casi <b>cuatro de cada diez hectáreas del país</b>
        se quedaran sin Sol a la vez.
      </p>
      <p>
        Once provincias cupieron <b>enteras</b> dentro de la franja: ${e.wholeProvinces.slice(0, -1).join(', ')} y
        ${e.wholeProvinces[e.wholeProvinces.length - 1]}. Zaragoza se quedó al 95 %, Guadalajara al 99 %,
        Valladolid al 98 %. Y luego están las que se partieron por la mitad: Cuenca y Valencia entraron
        justas al 49 %, Navarra al 53 %.
      </p>

      <h2>Los que se quedaron a las puertas</h2>
      <p>
        Lo más cruel de un eclipse es su borde. La diferencia entre ver la corona solar y ver un Sol
        mordido no es gradual: es una línea en el suelo. Y esa línea pasó
        <b><a href="${dist('11', '40.4168', '-3.7038', 10)}">a 11 kilómetros</a></b> del centro de
        <b>Madrid</b>, por el norte de la ciudad. Once kilómetros: menos de lo que mucha gente hace para
        ir a trabajar.
      </p>
      <table class="equiv-table">
        <thead><tr><th>Ciudad</th><th>Se quedó a…</th><th>Del borde</th></tr></thead>
        <tbody>
          <tr><td>Madrid</td><td><a href="${dist('11', '40.4168', '-3.7038', 10)}">11 km</a></td><td>sur</td></tr>
          <tr><td>Pamplona</td><td><a href="${dist('11', '42.8125', '-1.6458', 10)}">11 km</a></td><td>norte</td></tr>
          <tr><td>Barcelona</td><td><a href="${dist('31', '41.3874', '2.1686', 9)}">31 km</a></td><td>norte</td></tr>
          <tr><td>San Sebastián</td><td>42 km</td><td>norte</td></tr>
          <tr><td>Salamanca</td><td>45 km</td><td>sur</td></tr>
          <tr><td>Toledo</td><td>78 km</td><td>sur</td></tr>
        </tbody>
      </table>
      <p>
        Dentro, en cambio, entraron Oviedo, Santander, Bilbao, Vitoria, Logroño, León, Palencia,
        Burgos, Valladolid, Soria, Segovia, Guadalajara, Zaragoza, Teruel, Cuenca, Lleida, Tarragona,
        Castellón, Valencia, Palma, Ibiza y Maó. Un eclipse se mide en kilómetros, y por eso conviene
        <a href="/medir-distancias/">medirlos bien</a>.
      </p>

      <h2>La regla del 400: por qué el Sol y la Luna miden lo mismo</h2>
      <p>
        Que exista algo llamado «eclipse total» es una casualidad cósmica que roza lo absurdo. El Sol
        tiene <b>1.392.700 km</b> de diámetro y la Luna <b>3.475 km</b>: el Sol es <b>400 veces más
        grande</b>. Pero el Sol está a 149,6 millones de kilómetros y la Luna a 384.400: el Sol está
        <b>389 veces más lejos</b>. Dos cuatrocientos que se cancelan. Por eso los dos discos se ven
        casi idénticos desde aquí, y por eso la Luna puede tapar el Sol dejando asomar solo la corona.
      </p>
      <p>
        Como los dos números no son exactamente iguales —y además la Luna se acerca y se aleja entre
        356.500 y 406.700 km—, unas veces el disco lunar sobra y otras se queda corto. Cuando se queda
        corto, el eclipse es <b>anular</b> y deja un anillo de Sol. El 12 de agosto la Luna venía cerca
        de su perigeo y sobró un 4 %: por eso hubo totalidad.
      </p>
      <p>Puesto a escala humana, con la Luna reducida a un <b>balón de baloncesto</b> de 24 cm:</p>
      <table class="equiv-table">
        <thead><tr><th>Escala 1:14.478.333</th><th>Tamaño</th><th>A qué distancia</th></tr></thead>
        <tbody>
          <tr><td>La Luna</td><td>un balón de baloncesto (24 cm)</td><td>26,6 m: al fondo de la calle</td></tr>
          <tr><td>La Tierra</td><td>una pelota de 88 cm</td><td>—</td></tr>
          <tr><td>El Sol</td><td>una esfera de <b>96 metros</b> (un edificio de 30 plantas)</td><td><b><a href="${dist('10.3', '40.4168', '-3.7038', 11)}">10,3 km</a></b>: al otro lado de la ciudad</td></tr>
        </tbody>
      </table>
      <p>
        Ahí está el truco entero: un balón a la distancia de un portal tapando un edificio de treinta
        plantas que está a diez kilómetros. Pincha en los 10,3 km para verlos dibujados sobre tu ciudad
        y hacerte a la idea de dónde habría que poner ese Sol de juguete.
      </p>

      <h2>La carrera de la sombra: hasta 17.500 km/h</h2>
      <p>
        Aquí está el dato que más nos ha sorprendido al calcularlo. En todas partes se lee que la
        sombra de un eclipse viaja a <b>2.000 o 3.000 km/h</b>. Es verdad… para un eclipse con el Sol
        alto. En España no se pareció ni remotamente.
      </p>
      <p>
        Porque el eclipse del 12 de agosto fue <b>un eclipse de atardecer</b>: el Sol estaba a solo
        <b>12° sobre el horizonte</b> en Galicia y a <b>2°</b> en Menorca, ya casi poniéndose
        (<a href="${IGN_URL}" target="_blank" rel="noopener">circunstancias locales del IGN</a>). Y cuando
        el Sol está bajo, la sombra se proyecta de refilón sobre el suelo y se estira muchísimo, igual
        que tu propia sombra al atardecer. Una sombra estirada barre mucho más terreno en el mismo
        tiempo: la velocidad se multiplica por <b>1 ÷ seno de la altura del Sol</b>. Con el Sol a 8°,
        eso es multiplicar por siete.
      </p>
      <p>
        Tomando las posiciones de la línea central que publica la NASA cada dos minutos y midiendo las
        distancias entre ellas, esto es lo que iba haciendo la sombra sobre España:
      </p>
      <table class="equiv-table">
        <thead><tr><th>Tramo (hora peninsular)</th><th>Recorrido</th><th>Velocidad</th></tr></thead>
        <tbody>
          <tr><td>20:26 → 20:28 · entrando por Asturias</td><td>231 km</td><td>${fmtG(e.speedIn)} km/h</td></tr>
          <tr><td>20:28 → 20:30 · Castilla y León y Aragón</td><td>301 km</td><td>${fmtG(e.speedMid)} km/h</td></tr>
          <tr><td>20:30 → 20:32 · saliendo al Mediterráneo</td><td>583 km</td><td>${fmt(e.speedOut, 0)} km/h</td></tr>
        </tbody>
      </table>
      <p>
        La sombra <b>aceleró</b> mientras cruzaba el país, porque el Sol seguía bajando. Salió por
        Baleares a <b>${fmt(e.speedOut, 0)} km/h</b>: catorce veces la velocidad del sonido, casi cinco
        kilómetros por segundo, el doble de rápido que el avión más veloz jamás construido.
      </p>
      <p>
        Del punto donde tocó tierra, en <b>Luarca</b>, al punto donde la dejó, en <b>Peñíscola</b>, hay
        <b><a href="${dist('680', '43.624', '-6.626', 6)}">${e.crossKm} kilómetros</a></b> en línea
        recta. La sombra los recorrió en <b>3 minutos y 33 segundos</b>, a una media de
        ${fmt(11512, 0)} km/h. Para poner eso en perspectiva, con la distancia que mejor conocemos:
      </p>
      <table class="equiv-table">
        <thead><tr><th><a href="${dist('505', '40.4168', '-3.7038', 6)}">Madrid–Barcelona (505 km)</a></th><th>Tarda</th></tr></thead>
        <tbody>
          <tr><td>Andando</td><td>más de 4 días sin parar</td></tr>
          <tr><td>En coche</td><td>unas 5 horas y media</td></tr>
          <tr><td>En AVE</td><td>2 h 30 min</td></tr>
          <tr><td>En avión</td><td>1 h 15 min</td></tr>
          <tr><td><b>La sombra de la Luna sobre Aragón</b></td><td><b>3 min 22 s</b></td></tr>
          <tr><td><b>La sombra ya sobre el Mediterráneo</b></td><td><b>1 min 44 s</b></td></tr>
        </tbody>
      </table>
      <p>
        Y aun así, la totalidad duró <b>menos de dos minutos</b> en cada sitio (1 min 50 s cerca de
        Luarca, el máximo en España). No es contradictorio: la franja medía ${e.widthKm} km de ancho,
        pero lo que te pasa por encima es la sombra entera a diez mil kilómetros por hora. Estás dentro
        el tiempo que tarda en pasarte.
      </p>
      <p>
        Por cierto: que el Sol estuviera tan bajo también explica que hubiera que buscar horizontes
        despejados hacia el oeste. Si quieres saber hasta dónde llega tu vista cuando el Sol se pone,
        lo contamos en <a href="/a-que-distancia-esta-el-horizonte/">a qué distancia está el
        horizonte</a>.
      </p>

      <h2>Mide tu propio eclipse</h2>
      <p>
        Todas las cifras de este artículo son enlaces vivos: puedes moverlos, cambiarlos y ponerlos
        sobre el sitio que quieras. Si te has quedado con ganas:
      </p>
      <ul>
        <li>Dibuja <a href="${mapUrl}">los ${haLabel} hectáreas</a> de la franja sobre tu comunidad
          con el <a href="/">Hectareómetro</a>.</li>
        <li>Mira <a href="${dist('11', '40.4168', '-3.7038', 10)}">los 11 km</a> que dejaron a Madrid
          fuera, y compáralos con lo que tú recorres cada día.</li>
        <li>Traza a mano la comarca que te interese y saca su superficie exacta con
          <a href="/medir-superficie/">medir una superficie</a>, o la distancia entre dos puntos con
          <a href="/medir-distancias/">medir distancias</a>.</li>
        <li>Convierte las hectáreas a km² en el
          <a href="/hectareas-a-metros-cuadrados/">conversor de superficies</a>.</li>
      </ul>
      <p>
        El próximo eclipse total en España es el <b>2 de agosto de 2027</b>, y el siguiente, el
        <b>26 de enero de 2028</b> (anular). Tres en tres años después de un siglo sin ninguno. Habrá
        tiempo de medirlos.
      </p>

      <h2>Preguntas frecuentes</h2>
      <dl class="faq">
        <dt>¿Cuánta superficie de España se quedó a oscuras durante el eclipse?</dt>
        <dd>Unos <a href="${mapUrl}">${haLabel} hectáreas</a> (${km2Label} km²) de territorio español
          quedaron dentro de la franja de totalidad, el ${String(e.pctSpain).replace('.', ',')} % del
          país: casi cuatro de cada diez hectáreas. Es 2,1 veces la superficie de Castilla y León y
          unos ${pitchesLabel} campos de fútbol.</dd>

        <dt>¿Qué provincias entraron enteras en la franja de totalidad?</dt>
        <dd>Once: ${e.wholeProvinces.join(', ')}. En total la franja tocó ${e.provinces} provincias;
          Zaragoza quedó dentro al 95 %, Guadalajara al 99 % y Valladolid al 98 %.</dd>

        <dt>¿Por qué en Madrid no se vio el eclipse total?</dt>
        <dd>Porque el borde sur de la franja pasó a unos 11 kilómetros del centro de la ciudad, por el
          norte. En Madrid capital el Sol se tapó casi del todo, pero «casi» no cuenta: basta que
          asome una uña de Sol para que no se vea la corona ni se haga de noche. El norte de la
          provincia sí entró: un 41 % de su superficie.</dd>

        <dt>¿A qué velocidad se movió la sombra de la Luna sobre España?</dt>
        <dd>Entre ${fmtG(e.speedIn)} km/h al entrar por Asturias y ${fmt(e.speedOut, 0)} km/h al salir
          al Mediterráneo, acelerando durante todo el recorrido. Cruzó la Península, de Luarca a
          Peñíscola (${e.crossKm} km), en 3 minutos y 33 segundos. Es mucho más que los 2.000-3.000
          km/h habituales porque el Sol estaba muy bajo, casi poniéndose, y una sombra rasante barre
          el suelo mucho más deprisa.</dd>

        <dt>¿Por qué el Sol y la Luna se ven del mismo tamaño?</dt>
        <dd>Por una casualidad: el Sol es unas 400 veces más grande que la Luna (1.392.700 km frente a
          3.475 km), pero está unas 389 veces más lejos (149,6 millones de kilómetros frente a
          384.400). Las dos proporciones casi se cancelan, así que los discos se ven casi iguales
          desde la Tierra.</dd>

        <dt>¿Cuánto duró la totalidad del eclipse en España?</dt>
        <dd>Menos de dos minutos en cualquier punto: el máximo fueron 1 minuto y 50 segundos cerca de
          Luarca (Asturias), y fue bajando hasta poco más de minuto y medio en Baleares. La franja
          medía unos ${e.widthKm} km de ancho, pero la sombra la barría a más de 10.000 km/h.</dd>
      </dl>
      <p>
        ¿Quieres seguir midiendo cosas grandes? Mira
        <a href="/hectareas-quemadas-incendios-espana/">cuánta superficie arde en los incendios de
        España</a>, <a href="/cuanto-ocupan-centros-datos-aws-aragon/">cuánto ocupan los centros de
        datos de AWS en Aragón</a> o compara
        <a href="/hectarea-campo-de-futbol/">una hectárea con un campo de fútbol</a>. Y si lo tuyo son
        las distancias, tienes la <a href="/distancias/">herramienta de distancias</a>.
      </p>`;
  return {
    key: 'dimensiones-eclipse-2026', lang: 'es', ha: e.ha,
    family: 'hectareas', published: '2026-08-13', modified: '2026-08-13',
    slug: 'las-dimensiones-del-eclipse',
    path: '/las-dimensiones-del-eclipse/',
    presetExtra: ' var PRESET_ZOOM = 6; var PRESET_LAT = 41.6; var PRESET_LON = -3.2;',
    title: 'Las dimensiones del eclipse: 20 millones de hectáreas de España a oscuras | Hectareómetro',
    description: `La franja de totalidad del eclipse del 12 de agosto de 2026 cubrió ${haLabel} hectáreas de España, el ${String(e.pctSpain).replace('.', ',')} % del país. La superficie, la regla del 400 y la sombra a 17.500 km/h, dibujadas a escala.`,
    h1: 'Las dimensiones del eclipse',
    intro,
    question: '¿Cuánta superficie de España cubrió la franja de totalidad del eclipse?',
    answer: `La franja de totalidad del eclipse del 12 de agosto de 2026 cubrió unos ${haLabel} hectáreas (${km2Label} km²) de territorio español, el ${String(e.pctSpain).replace('.', ',')} % del país, repartidas por ${e.provinces} provincias, once de ellas enteras.`,
    faqs: [
      { q: '¿Cuánta superficie de España se quedó a oscuras durante el eclipse?', a: `Unos ${haLabel} hectáreas (${km2Label} km²) de territorio español quedaron dentro de la franja de totalidad, el ${String(e.pctSpain).replace('.', ',')} % del país: casi cuatro de cada diez hectáreas. Es 2,1 veces la superficie de Castilla y León y unos ${pitchesLabel} campos de fútbol.` },
      { q: '¿Qué provincias entraron enteras en la franja de totalidad?', a: `Once: ${e.wholeProvinces.join(', ')}. En total la franja tocó ${e.provinces} provincias; Zaragoza quedó dentro al 95 %, Guadalajara al 99 % y Valladolid al 98 %.` },
      { q: '¿Por qué en Madrid no se vio el eclipse total?', a: 'Porque el borde sur de la franja pasó a unos 11 kilómetros del centro de la ciudad, por el norte. En Madrid capital el Sol se tapó casi del todo, pero «casi» no cuenta: basta que asome una uña de Sol para que no se vea la corona ni se haga de noche. El norte de la provincia sí entró: un 41 % de su superficie.' },
      { q: '¿A qué velocidad se movió la sombra de la Luna sobre España?', a: `Entre ${fmtG(e.speedIn)} km/h al entrar por Asturias y ${fmt(e.speedOut, 0)} km/h al salir al Mediterráneo, acelerando durante todo el recorrido. Cruzó la Península, de Luarca a Peñíscola (${e.crossKm} km), en 3 minutos y 33 segundos. Es mucho más que los 2.000-3.000 km/h habituales porque el Sol estaba muy bajo, casi poniéndose, y una sombra rasante barre el suelo mucho más deprisa.` },
      { q: '¿Por qué el Sol y la Luna se ven del mismo tamaño?', a: 'Por una casualidad: el Sol es unas 400 veces más grande que la Luna (1.392.700 km frente a 3.475 km), pero está unas 389 veces más lejos (149,6 millones de kilómetros frente a 384.400). Las dos proporciones casi se cancelan, así que los discos se ven casi iguales desde la Tierra.' },
      { q: '¿Cuánto duró la totalidad del eclipse en España?', a: `Menos de dos minutos en cualquier punto: el máximo fueron 1 minuto y 50 segundos cerca de Luarca (Asturias), y fue bajando hasta poco más de minuto y medio en Baleares. La franja medía unos ${e.widthKm} km de ancho, pero la sombra la barría a más de 10.000 km/h.` },
    ],
    linkLabel: 'Las dimensiones del eclipse',
  };
}

// ---- ¿Cuántas hectáreas ocupa una planta solar? ---------------------------
//
// Editorial data for the solar-plant article. Spanish-only (the frame is the
// debate about rustic land in Spain). Everything below is either quoted from a
// primary source or computed here from primary-source figures.
//
// PRIMARY SOURCES
// · MAPA, «AgrInfo nº 37. Extensión y evolución de los parques fotovoltaicos en
//   España» (junio de 2024). https://www.mapa.gob.es/dam/mapa/contenido/ministerio/servicios/servicios-de-informacion/analisis-y-prospectiva/ayp-serie-agrinfo/ayp_37_parquefotovoltaico.pdf
//   Cifras usadas: ~50.000 ha de parques fotovoltaicos en 2023 (la misma cifra
//   por dos vías, la encuesta ESYRCE y la inferida desde la potencia registrada
//   en el MITERD), el 0,2 % de la superficie agraria útil; crecimiento acumulado
//   2016-2023 del 166 %, por encima del 20 % anual desde 2020; Castilla-La
//   Mancha 11.460 ha y Extremadura 11.340 ha (el 48 % del total); de las 23.095
//   ha nuevas de paneles detectadas entre 2012 y 2022, el 82 % (18.905 ha) venía
//   de secano, el 11 % (2.449 ha) de regadío y el 7 % de forestal y no agrario,
//   desplazando sobre todo cereal, barbecho, girasol y olivar; los proyectos de
//   más de 50 MW evaluados favorablemente en enero de 2023 sumaban otras ~50.000
//   ha, con lo que el total rondaría las 100.000 ha si se ejecutan todos.
// · Red Eléctrica: 50.000,6 MW de solar fotovoltaica instalada a 1 de febrero de
//   2026, de los que 8.978,5 MW son autoconsumo (tejados, no ocupan suelo
//   agrario); más de 41.500 MW conectados a la red sin contar autoconsumo al
//   cierre de 2025, frente a 32.350 MW al cierre de 2024; 50.188 GWh generados
//   por la fotovoltaica en 2025, el 18,4 % de la generación nacional.
//   https://www.pv-magazine.es/2026/02/11/espana-supera-los-50-gw-de-potencia-fotovoltaica-instalada/
// · IDAE, «Consumos del Sector Residencial en España»: 3.487 kWh al año de
//   consumo eléctrico medio por hogar.
// · Haza del Sol (Alfanar Energía España): 275 ha y 150 MW en Fuentelencina y
//   Berninches, 13 municipios afectados (11 de Guadalajara y 2 de Madrid), línea
//   de 220 kV y subestación en Berninches; calificación urbanística publicada en
//   el DOCM el 29 de junio de 2026. https://www.elespanol.com/eldigitalcastillalamancha/region/guadalajara/20260629/macroplanta-solar-hectareas-afecta-municipios-guadalajara-da-nuevo-paso-adelante/1003744303252_0.html
// · Antequera y Mollina (Jinko Power): cuatro plantas, 329 ha, 175 MWp, 135
//   millones de euros, 370.000 MWh al año y 60.000 hogares abastecidos según la
//   promotora. https://elsoldeantequera.com/antequera/una-empresa-china-invertira-135-millones-de-euros-en-una-planta-solar-de-329-hectareas-en-antequera/
// · Torres de la Alameda y Villalbilla (Madrid): 290 ha y más de 155.000 paneles.
//   https://www.hibridosyelectricos.com/energia/155000-paneles-solares-en-superficie-400-campos-futbol-macroproyecto-solar-comunidad-madrid-no-gusta-todos_82970_102.html
// · Llucmajor (Mallorca), 20 de julio de 2026: Calablava 4 (103,69 ha, 67.232
//   paneles) y Llucmajor Solar (39,4 ha, 70.602 paneles), 143 ha en total.
//   https://www.ultimahora.es/noticias/part-forana/2026/07/20/2673123/luz-verde-mas-200-campos-futbol-suelo-rustico-ocupados-placas-solares-llucmajor.html
//
// CALCULADO AQUÍ
// · Ratio ha/MW de los dos proyectos con las dos cifras publicadas: 275/150 =
//   1,8 y 329/175 = 1,9 ha por MW. Confirma la regla de ~2 ha/MW con la que el
//   MAPA infiere superficie desde la potencia registrada.
// · Superficie ocupada HOY por las plantas en suelo: 41.500 MW (sin
//   autoconsumo) × ~2 ha/MW ≈ 80.000 ha = 800 km². Segunda vía de control: las
//   50.000 ha del MAPA en 2023 escaladas por el crecimiento de potencia
//   (25.500 → 41.500 MW, ×1,63) dan 81.400 ha. Las dos rutas coinciden.
// · Círculo equivalente a 80.000 ha: radio de 15,96 km (√(800/π)).
// · Metros cuadrados de planta por hogar abastecido, por dos vías:
//   (a) horas equivalentes de 2025 = 50.188 GWh / potencia media del año
//       ((32.350 + 41.500)/2 = 36.925 MW) = 1.359 h → 1 MW abastece
//       1.359.000 kWh / 3.487 kWh = 390 hogares → 1,9 ha (19.000 m²) / 390 =
//       49 m² por hogar;
//   (b) cifras de la promotora de Antequera: 3.290.000 m² / 60.000 hogares =
//       55 m² por hogar. Horquilla: medio centenar de metros cuadrados.
// · Campos de fútbol de cada proyecto a 0,714 ha por campo (105 × 68 m, la
//   medida que usa todo el sitio): 275 ha → 385, 329 → 461, 290 → 406,
//   143 → 200, 103,69 → 145 y 39,4 → 55. Sirven para comprobar los titulares.
const SOLAR = {
  hazaHa: 275,
  hazaMw: 150,
  antequeraHa: 329,
  antequeraMw: 175,
  antequeraHomes: 60000,
  madridHa: 290,
  madridPanels: 155000,
  llucmajorHa: 143,
  calablavaHa: 103.69,
  llucmajorSolarHa: 39.4,
  haMapa2023: 50000,
  clmHa: 11460,
  extremaduraHa: 11340,
  growthPct: 166,
  newHa: 23095,
  secanoHa: 18905,
  regadioHa: 2449,
  haIfAllBuilt: 100000,
  mwGround2025: 41500,     // REE, sin autoconsumo, cierre de 2025
  mwGround2024: 32350,     // REE, sin autoconsumo, cierre de 2024
  mwSelfFeb2026: 8978.5,   // autoconsumo incluido en los 50.000,6 MW totales
  gwh2025: 50188,
  homeKwhYear: 3487,       // IDAE
  haEstimate: 80000,
};

function solarPlantArticle() {
  const s = SOLAR;
  const MAPA_URL = 'https://www.mapa.gob.es/es/prensa/ultimas-noticias/detalle_noticias/los-parques-fotovoltaicos-ocupan-en-espana-una-extension-equivalente-al-0-2---de-la-superficie-agraria-util/f907b139-85d2-411a-b580-62d6e2344545';
  const AGRINFO_URL = 'https://www.mapa.gob.es/dam/mapa/contenido/ministerio/servicios/servicios-de-informacion/analisis-y-prospectiva/ayp-serie-agrinfo/ayp_37_parquefotovoltaico.pdf';
  const ESPANOL_URL = 'https://www.elespanol.com/eldigitalcastillalamancha/region/guadalajara/20260629/macroplanta-solar-hectareas-afecta-municipios-guadalajara-da-nuevo-paso-adelante/1003744303252_0.html';
  const ANTEQUERA_URL = 'https://elsoldeantequera.com/antequera/una-empresa-china-invertira-135-millones-de-euros-en-una-planta-solar-de-329-hectareas-en-antequera/';
  const MADRID_URL = 'https://www.hibridosyelectricos.com/energia/155000-paneles-solares-en-superficie-400-campos-futbol-macroproyecto-solar-comunidad-madrid-no-gusta-todos_82970_102.html';
  const LLUCMAJOR_URL = 'https://www.ultimahora.es/noticias/part-forana/2026/07/20/2673123/luz-verde-mas-200-campos-futbol-suelo-rustico-ocupados-placas-solares-llucmajor.html';
  const REE_URL = 'https://www.pv-magazine.es/2026/02/11/espana-supera-los-50-gw-de-potencia-fotovoltaica-instalada/';

  // The 275 ha of Haza del Sol drawn between Fuentelencina and Berninches.
  const mapUrl = `/?ha=${s.hazaHa}&lat=40.5445&lon=-2.8415&z=14`;
  // Every solar park in Spain as a single circle over Madrid (radius ~16 km).
  const spainMapUrl = `/?ha=${s.haEstimate}&lat=${MADRID.lat}&lon=${MADRID.lon}&z=10`;
  // es-ES leaves 4-digit numbers ungrouped ("1120"); force the thousands dot.
  const fmtG = n => n.toLocaleString('es-ES', { useGrouping: 'always', maximumFractionDigits: 0 });
  const pitches = ha => fmtG(Math.round(ha / 0.714));
  const dec = (n, d = 1) => fmt(n, d);

  const hazaRatio = dec(s.hazaHa / s.hazaMw);                  // 1,8
  const antequeraRatio = dec(s.antequeraHa / s.antequeraMw);   // 1,9
  const avgMw = (s.mwGround2024 + s.mwGround2025) / 2;         // 36.925 MW
  const eqHours = Math.round((s.gwh2025 * 1000) / avgMw);      // 1.359 h
  const homesPerMw = Math.round((eqHours * 1000) / s.homeKwhYear); // 390
  const m2PerHomeCalc = Math.round((1.9 * 10000) / homesPerMw);    // 49 m²
  const m2PerHomePromo = Math.round((s.antequeraHa * 10000) / s.antequeraHomes); // 55 m²
  const circleKm = fmt(Math.round(Math.sqrt((s.haEstimate / 100) / Math.PI)), 0); // 16 km
  const burned2025 = BURNED_BY_YEAR.find(r => r.year === 2025).ha;
  const burnedShare = Math.round(burned2025 / s.haEstimate * 10) / 10; // 4,4 veces
  const awsTimes = Math.round(s.haEstimate / AWS_ARAGON.ha);   // 100 veces

  const intro = `      <p>
        Una planta solar fotovoltaica ocupa <b>alrededor de 2 hectáreas por cada megavatio</b> que instala.
        Con esa regla, un huerto solar modesto se queda en 10 o 20 hectáreas, y una macroplanta de las que
        salen en el telediario se va a las <b>200-350 hectáreas</b>. La de <b>Haza del Sol</b>, en tramitación
        entre Fuentelencina y Berninches (Guadalajara), ocupará
        <b><a href="${mapUrl}">${s.hazaHa} hectáreas</a></b> con ${s.hazaMw} MW de potencia. Pincha en el enlace
        para verlas dibujadas a escala sobre la Alcarria, y arrastra el mapa hasta tu pueblo.
      </p>
      <p>
        ${s.hazaHa} hectáreas son <b>2,75 km²</b> y unos <b>${pitches(s.hazaHa)} campos de fútbol</b>
        (cada campo, <a href="/hectarea-campo-de-futbol/">0,714 hectáreas</a>). No es una cifra excepcional:
        es más o menos lo que mide hoy cualquier proyecto grande, y por eso el debate sobre el suelo rústico
        se ha convertido en una discusión sobre hectáreas.
      </p>

      <h2>La regla: unas 2 hectáreas por megavatio</h2>
      <p>
        La superficie no la marcan solo los paneles: entre filas hay que dejar pasillos para que no se den
        sombra, y a eso se suman los caminos, las zanjas, los inversores y la subestación. De ahí que el
        <a href="${AGRINFO_URL}" target="_blank" rel="noopener">Ministerio de Agricultura</a> infiera la
        superficie ocupada a partir de la potencia registrada con una regla de este orden. Los dos proyectos
        de 2026 que publican a la vez hectáreas y megavatios la confirman:
      </p>
      <table class="equiv-table">
        <thead><tr><th>Proyecto</th><th>Superficie</th><th>Potencia</th><th>ha por MW</th><th>Campos de fútbol</th></tr></thead>
        <tbody>
          <tr><td>Haza del Sol (Guadalajara)</td><td><a href="${mapUrl}">${s.hazaHa} ha</a></td><td>${s.hazaMw} MW</td><td>${hazaRatio}</td><td>${pitches(s.hazaHa)}</td></tr>
          <tr><td>Antequera y Mollina (Málaga)</td><td>${s.antequeraHa} ha</td><td>${s.antequeraMw} MWp</td><td>${antequeraRatio}</td><td>${pitches(s.antequeraHa)}</td></tr>
          <tr><td>Torres de la Alameda y Villalbilla (Madrid)</td><td>${s.madridHa} ha</td><td>—</td><td>—</td><td>${pitches(s.madridHa)}</td></tr>
          <tr><td>Calablava 4 y Llucmajor Solar (Mallorca)</td><td>${s.llucmajorHa} ha</td><td>—</td><td>—</td><td>${pitches(s.llucmajorHa)}</td></tr>
        </tbody>
      </table>
      <p>
        Fuentes: <a href="${ESPANOL_URL}" target="_blank" rel="noopener">El Español</a> (Haza del Sol,
        promovida por Alfanar y con 13 municipios afectados, once en Guadalajara y dos en Madrid),
        <a href="${ANTEQUERA_URL}" target="_blank" rel="noopener">El Sol de Antequera</a> (Jinko Power, cuatro
        plantas y 135 millones de euros), <a href="${MADRID_URL}" target="_blank" rel="noopener">Híbridos y
        Eléctricos</a> (más de ${fmt(s.madridPanels, 0)} paneles al este de Madrid) y
        <a href="${LLUCMAJOR_URL}" target="_blank" rel="noopener">Última Hora</a> (Llucmajor, autorizadas el 20
        de julio de 2026). La columna de campos de fútbol es cuenta nuestra.
      </p>

      <h2>Por qué se cuentan en campos de fútbol (y por qué esta vez el cálculo está bien)</h2>
      <p>
        Este sitio nació porque «se han quemado X campos de fútbol» casi siempre engaña: como
        <a href="/hectarea-campo-de-futbol/">un campo mide 0,714 hectáreas</a> y no una, el número de campos
        sale más grande que el de hectáreas y la superficie parece mayor de lo que es. Así que hemos hecho
        la cuenta con los titulares de las plantas solares de este verano, y la sorpresa es que <b>salen
        bien</b>:
      </p>
      <ul>
        <li>Llucmajor, «más de 200 campos de fútbol»: ${s.llucmajorHa} ha ÷ 0,714 = <b>${pitches(s.llucmajorHa)} campos</b>. ✔</li>
        <li>Calablava 4, «unos 145»: ${dec(s.calablavaHa, 2)} ha = <b>${pitches(s.calablavaHa)} campos</b>. ✔</li>
        <li>Llucmajor Solar, «alrededor de 55»: ${dec(s.llucmajorSolarHa)} ha = <b>${pitches(s.llucmajorSolarHa)} campos</b>. ✔</li>
        <li>Madrid, «400 campos»: ${s.madridHa} ha = <b>${pitches(s.madridHa)} campos</b>. ✔ (el «450» que también circula sí se pasa).</li>
      </ul>
      <p>
        Es decir: en fotovoltaica la prensa está dividiendo por 0,71 y no confundiendo el campo con la
        hectárea. La comparación sigue siendo poco útil —casi nadie sabe cuánto ocupan 385 campos de fútbol
        seguidos—, pero al menos la aritmética es honesta. Si prefieres verlo,
        <a href="${mapUrl}">dibuja las ${s.hazaHa} hectáreas sobre tu pueblo</a> o compáralas con
        <a href="/300-hectareas/">300 hectáreas</a>.
      </p>

      <h2>Cuánto suelo ocupan todas las plantas solares de España</h2>
      <p>
        En 2023, el Ministerio de Agricultura midió la fotovoltaica española por dos caminos independientes
        —la encuesta de superficies ESYRCE y la potencia inscrita en el registro del MITERD— y los dos dieron
        lo mismo: <b><a href="${MAPA_URL}" target="_blank" rel="noopener">cerca de ${fmt(s.haMapa2023, 0)}
        hectáreas</a></b> de parques fotovoltaicos, el <b>0,2 % de la superficie agraria útil</b> del país.
        Castilla-La Mancha (${fmt(s.clmHa, 0)} ha) y Extremadura (${fmt(s.extremaduraHa, 0)} ha) concentraban
        el 48 %. Desde 2016 esa superficie ha crecido un ${s.growthPct} %, con subidas de más del 20 % cada año.
      </p>
      <p>
        Desde entonces la potencia se ha disparado. Al cierre de 2025 España tenía más de
        <b>${fmt(s.mwGround2025, 0)} MW</b> fotovoltaicos conectados a la red sin contar el autoconsumo
        (los cerca de 9.000 MW que hay en tejados no ocupan campo), según
        <a href="${REE_URL}" target="_blank" rel="noopener">los datos de Red Eléctrica</a>. Aplicando la regla
        de 2 ha/MW salen <b><a href="${spainMapUrl}">unas ${fmt(s.haEstimate, 0)} hectáreas</a></b>, 800 km².
        Por la otra vía —escalar las ${fmt(s.haMapa2023, 0)} ha de 2023 con el crecimiento de potencia— salen
        81.400. Las dos rutas coinciden, así que la cifra es sólida como orden de magnitud.
      </p>
      <p>Y ${fmt(s.haEstimate, 0)} hectáreas, puestas en perspectiva, son esto:</p>
      <table class="equiv-table">
        <thead><tr><th>Toda la fotovoltaica en suelo de España…</th><th>Equivale a</th></tr></thead>
        <tbody>
          <tr><td>Superficie estimada</td><td><a href="${spainMapUrl}">≈ ${fmt(s.haEstimate, 0)} hectáreas</a> (800 km²)</td></tr>
          <tr><td>Dibujada como un círculo</td><td>${circleKm} km de radio</td></tr>
          <tr><td>Porcentaje de España</td><td>0,16 %</td></tr>
          <tr><td>Lo que ardió en España en 2025</td><td>${dec(burnedShare)} veces esta superficie</td></tr>
          <tr><td>Los centros de datos de AWS en Aragón</td><td>${awsTimes} veces menos</td></tr>
        </tbody>
      </table>
      <p>
        Dicho de otro modo: todos los huertos solares de España juntos caben en un círculo de
        ${circleKm} kilómetros de radio, ocupan menos de la cuarta parte de lo que
        <a href="/hectareas-quemadas-incendios-espana/">ardió en el verano de 2025</a>
        (${fmt(Math.round(burned2025), 0)} hectáreas) y unas ${awsTimes} veces lo que van a ocupar
        <a href="/cuanto-ocupan-centros-datos-aws-aragon/">los centros de datos de AWS en Aragón</a>.
        El propio ministerio avisa de que, si se construyen todos los proyectos de más de 50 MW que ya tenían
        evaluación favorable, la superficie rondaría las
        <a href="/100000-hectareas/">${fmt(s.haIfAllBuilt, 0)} hectáreas</a>.
      </p>

      <h2>¿De qué tierras salen esas hectáreas?</h2>
      <p>
        Es la parte que enciende el debate en los pueblos, y hay dato. Entre 2012 y 2022 el ministerio
        detectó <b>${fmt(s.newHa, 0)} hectáreas nuevas</b> de paneles, y las rastreó hasta el uso que tenía
        antes cada parcela: el <b>82 %</b> (${fmt(s.secanoHa, 0)} ha) era <b>secano</b>, el <b>11 %</b>
        (${fmtG(s.regadioHa)} ha) <b>regadío</b> y el 7 % restante, forestal y no agrario. Los cultivos
        desplazados fueron sobre todo cereal, barbecho, girasol y olivar. Traducido: la fotovoltaica se está
        comiendo, casi siempre, la tierra agrícola menos productiva —lo que no quita que sea la tierra de
        alguien, como recuerdan los agricultores de Fuentelencina con sus almendros y sus colmenas.
      </p>

      <h2>Medio centenar de metros cuadrados por hogar</h2>
      <p>
        La cifra que de verdad ayuda a decidir no es cuántas hectáreas ocupa una planta, sino cuánta
        superficie hace falta <b>por cada hogar al que da luz</b>. Sale por dos caminos y los dos llevan al
        mismo sitio:
      </p>
      <ul>
        <li>Con los datos de 2025: la fotovoltaica española generó ${fmt(s.gwh2025, 0)} GWh con una potencia
          media de ${fmt(Math.round(avgMw), 0)} MW, o sea <b>${fmtG(eqHours)} horas equivalentes</b>. Un
          megavatio da entonces para unos <b>${homesPerMw} hogares</b> (a ${fmtG(s.homeKwhYear)} kWh al año
          por vivienda, el consumo medio según el IDAE) y ocupa 1,9 hectáreas → <b>${m2PerHomeCalc} m² por
          hogar</b>.</li>
        <li>Con las cifras de la promotora de Antequera: ${s.antequeraHa} hectáreas para
          ${fmt(s.antequeraHomes, 0)} hogares → <b>${m2PerHomePromo} m² por hogar</b>.</li>
      </ul>
      <p>
        <b>Unos 50 metros cuadrados de campo por vivienda</b>: el tamaño de un estudio pequeño, o cuatro
        plazas de garaje. Es la manera más honesta de mirar la cifra, porque pone el suelo ocupado al lado
        de lo que se saca de él.
      </p>

      <h2>Dibuja la planta que te toca de cerca</h2>
      <p>
        Si tienes un proyecto en tramitación al lado de casa, la superficie viene en el anuncio del boletín
        oficial. Escribe ese número de hectáreas en el <a href="/">Hectareómetro</a> y arrastra el círculo
        hasta tu término municipal; o, si quieres el contorno exacto en vez de un círculo, usa
        <a href="/medir-superficie/">la herramienta de medir superficies</a> para dibujar el polígono sobre
        el mapa y compartir el enlace. Y si lo que te dan son metros cuadrados, el
        <a href="/hectareas-a-metros-cuadrados/">conversor de unidades de superficie</a> los pasa a hectáreas.
      </p>

      <h2>Preguntas frecuentes</h2>
      <dl class="faq">
        <dt>¿Cuántas hectáreas ocupa una planta solar?</dt>
        <dd>Unas <b>2 hectáreas por megavatio</b> instalado. Un huerto solar pequeño ocupa 10-20 hectáreas y
          una macroplanta, entre 200 y 350: la de <a href="${mapUrl}">Haza del Sol</a> (Guadalajara) ocupará
          ${s.hazaHa} hectáreas con ${s.hazaMw} MW, y la de Antequera y Mollina, ${s.antequeraHa} con
          ${s.antequeraMw} MWp.</dd>

        <dt>¿Cuántos campos de fútbol son 275 hectáreas?</dt>
        <dd>Unos <b>${pitches(s.hazaHa)} campos de fútbol</b>, contando cada campo como
          <a href="/hectarea-campo-de-futbol/">0,714 hectáreas</a> (105 × 68 m). Ojo: un campo de fútbol
          <b>no</b> es una hectárea, es algo menos de tres cuartos.</dd>

        <dt>¿Cuánto suelo ocupan todas las plantas solares de España?</dt>
        <dd>El Ministerio de Agricultura midió <b>${fmt(s.haMapa2023, 0)} hectáreas</b> en 2023, el 0,2 % de
          la superficie agraria útil. Con los ${fmt(s.mwGround2025, 0)} MW en suelo del cierre de 2025 la
          estimación sube a <a href="${spainMapUrl}">unas ${fmt(s.haEstimate, 0)} hectáreas</a> (800 km², el
          0,16 % del país).</dd>

        <dt>¿Cuánta superficie hace falta por hogar abastecido?</dt>
        <dd>Alrededor de <b>50 metros cuadrados</b> de planta por vivienda: entre ${m2PerHomeCalc} m² con las
          horas equivalentes reales de 2025 y el consumo medio del IDAE, y ${m2PerHomePromo} m² con las cifras
          que da la promotora de la planta de Antequera.</dd>

        <dt>¿Qué tierras ocupan los parques fotovoltaicos?</dt>
        <dd>De las ${fmt(s.newHa, 0)} hectáreas nuevas de paneles detectadas entre 2012 y 2022, el 82 % venía
          de secano, el 11 % de regadío y el 7 % de terreno forestal y no agrario, desplazando sobre todo
          cereal, barbecho, girasol y olivar.</dd>
      </dl>
      <p>
        ¿Quieres ver otras superficies a escala? Prueba el <a href="/">Hectareómetro</a>, compara
        <a href="/hectarea-campo-de-futbol/">una hectárea con un campo de fútbol</a>, mira
        <a href="/cuanto-ocupan-centros-datos-aws-aragon/">cuánto ocupan los centros de datos de AWS en
        Aragón</a> o <a href="/hectareas-quemadas-incendios-espana/">cuánta superficie arde cada verano en
        España</a>.
      </p>`;

  return {
    key: 'solar-plant-hectares', lang: 'es', ha: s.hazaHa,
    family: 'hectareas', published: '2026-08-18', modified: '2026-08-18',
    slug: 'cuantas-hectareas-ocupa-una-planta-solar',
    path: '/cuantas-hectareas-ocupa-una-planta-solar/',
    presetExtra: ' var PRESET_ZOOM = 14; var PRESET_LAT = 40.5445; var PRESET_LON = -2.8415;',
    title: '¿Cuántas hectáreas (y campos de fútbol) ocupa una planta solar? | Hectareómetro',
    description: `Una planta solar ocupa unas 2 hectáreas por MW: las macroplantas de 2026 rondan las 275-329 hectáreas, unos ${pitches(s.hazaHa)} campos de fútbol. Míralo dibujado a escala, con cuánto suelo ocupa ya la fotovoltaica en España.`,
    h1: '¿Cuánta superficie ocupa una planta solar fotovoltaica?',
    intro,
    question: '¿Cuántas hectáreas ocupa una planta solar?',
    answer: `Una planta solar fotovoltaica ocupa unas 2 hectáreas por megavatio instalado: los huertos pequeños se quedan en 10-20 hectáreas y las macroplantas rondan las 200-350 (Haza del Sol, en Guadalajara, ${s.hazaHa} hectáreas con ${s.hazaMw} MW, unos ${pitches(s.hazaHa)} campos de fútbol).`,
    faqs: [
      { q: '¿Cuántas hectáreas ocupa una planta solar?', a: `Unas 2 hectáreas por megavatio instalado. Un huerto solar pequeño ocupa 10-20 hectáreas y una macroplanta, entre 200 y 350: la de Haza del Sol (Guadalajara) ocupará ${s.hazaHa} hectáreas con ${s.hazaMw} MW, y la de Antequera y Mollina, ${s.antequeraHa} con ${s.antequeraMw} MWp.` },
      { q: '¿Cuántos campos de fútbol son 275 hectáreas?', a: `Unos ${pitches(s.hazaHa)} campos de fútbol, contando cada campo como 0,714 hectáreas (105 × 68 m). Ojo: un campo de fútbol no es una hectárea, es algo menos de tres cuartos.` },
      { q: '¿Cuánto suelo ocupan todas las plantas solares de España?', a: `El Ministerio de Agricultura midió ${fmt(s.haMapa2023, 0)} hectáreas en 2023, el 0,2 % de la superficie agraria útil. Con los ${fmt(s.mwGround2025, 0)} MW en suelo del cierre de 2025 la estimación sube a unas ${fmt(s.haEstimate, 0)} hectáreas (800 km², el 0,16 % del país).` },
      { q: '¿Cuánta superficie hace falta por hogar abastecido?', a: `Alrededor de 50 metros cuadrados de planta por vivienda: entre ${m2PerHomeCalc} m² con las horas equivalentes reales de 2025 y el consumo medio del IDAE, y ${m2PerHomePromo} m² con las cifras que da la promotora de la planta de Antequera.` },
      { q: '¿Qué tierras ocupan los parques fotovoltaicos?', a: `De las ${fmt(s.newHa, 0)} hectáreas nuevas de paneles detectadas entre 2012 y 2022, el 82 % venía de secano, el 11 % de regadío y el 7 % de terreno forestal y no agrario, desplazando sobre todo cereal, barbecho, girasol y olivar.` },
    ],
    linkLabel: 'Cuántas hectáreas ocupa una planta solar',
  };
}

// Hub of the area block of «El origen de las unidades»: hectárea, acre and
// fanega, and why almost every land unit is a day of work except the hectare.
// Bilingual (first bilingual article of the hectares family: ARTICLES now get
// their output dir from page.path). Preset: 1 ha over the Plaza Mayor of
// Madrid (~129 × 94 m, ~1,2 ha) on es, over Trafalgar Square on en.
// Data validated 2026-10-22 (web):
// - Are/hectare: French law of 18 Germinal An III (7-apr-1795) defined the
//   are (100 m², from Latin area); hectare = 100 ares.
//   https://en.wikipedia.org/wiki/Hectare
// - Spain: Real Decreto 2032/2009 (unidades legales de medida), table 6 lists
//   the hectárea (1 ha = 1 hm² = 10⁴ m²) among the non-SI units accepted for
//   use with the SI; table 8 keeps the área for "superficies agrarias y
//   fincas". https://www.boe.es/buscar/act.php?id=BOE-A-2010-927
//   BIPM SI Brochure v4.01 (jun-2026) dropped the special "accepted" status
//   of every non-SI unit. https://www.bipm.org/en/-/2026-06-04-updated-si-brochure-clarifies-the-status-of-non-si-units
// - Acre: one chain by one furlong (66 × 660 ft) = 4.840 yd² = 43.560 ft²
//   = 4.046,8564224 m² since the 1959 yard; medieval idea: what a team of oxen
//   ploughs in a day; Act on the Composition of Yards and Perches (c. 1300):
//   40 perches by 4; 640 acres = 1 sq mile; US survey acre retired end of
//   2022; UK dropped it as a primary trade unit on 1-oct-1995; Irish acre
//   6.560 m², Scottish ~5.080 m²; feddan 4.200 m². https://en.wikipedia.org/wiki/Acre
// - Fanega de tierra: the land sown with a fanega of grain. CORRECTED on
//   2026-11-11 (the first version copied es.wikipedia): the official value of
//   the fanega de marco real (576 estadales cuadrados) is 6.439,56 m², not the
//   6.459,6 the DLE prints, and the provincial values now come from the Real
//   Orden of 9-dec-1852 (Albacete 7.005,69, Murcia 6.707,88, Córdoba 6.121,23,
//   Sevilla 5.944,72, Tenerife 5.248,29, Toledo 4.697,07, Madrid 3.423,81,
//   Valencia 831,0964); the «Extremadura 6.400 / Burgos 3.424 / Murcia 2.800 /
//   Galicia 2.103» rows and the faddān etymology had no source and are gone.
//   See the sources above fanegaArticle().
//   https://www.cem.es/sites/default/files/2019-11/00000458recurso.pdf
const AREA_UNITS_ALTERNATES = {
  es: '/unidades-de-superficie/',
  en: '/en/area-units/',
};

function areaUnitsArticle(lang) {
  const es = lang === 'es';
  if (es) {
  const conv = '/hectareas-a-metros-cuadrados/';
  const plaza = 'lat=40.4155&lon=-3.7074&z=17';
  const intro = `      <p>
        <b>Una hectárea son 10.000 metros cuadrados</b>: un cuadrado de 100 × 100 metros. Un acre
        son 4.046,86. Una fanega, depende de a quién se lo preguntes: 6.439,56 en Castilla, 3.424 en
        Madrid, 831 en Valencia. Las tres miden la tierra, pero solo una salió de una
        regla; las otras dos salieron de <b>un día de trabajo</b>. Esa es toda la historia de las
        unidades de superficie.
      </p>
      <p>
        El mapa de arriba dibuja <b>una hectárea</b> sobre la Plaza Mayor de Madrid, que mide unos
        129 × 94 metros: un poco más de una hectárea. Compárala con
        <a href="/?ha=0.4047&${plaza}">un acre</a> (menos de la mitad) o con
        <a href="/?ha=0.644&${plaza}">una fanega castellana</a> (dos tercios). Este artículo
        forma parte de la serie sobre el origen de las unidades, junto a
        <a href="/unidades-de-distancia/">las unidades de distancia</a>. Si solo quieres el
        número, el <a href="${conv}">conversor de superficies</a> lo hace al instante.
      </p>

      <h2>Todas las unidades de superficie, de un vistazo</h2>
      <p>
        Cada fila lleva a la conversión ya hecha o a la superficie dibujada en el mapa:
      </p>
      <table class="equiv-table">
        <thead><tr><th>Unidad</th><th>Cuánto es</th><th>De dónde sale</th></tr></thead>
        <tbody>
          <tr><td><a href="${conv}?a=1&u=m2">Metro cuadrado</a></td><td>1 m²</td><td>La unidad del Sistema Internacional</td></tr>
          <tr><td><a href="${conv}?a=100&u=m2">Área</a></td><td>100 m²</td><td>Un cuadrado de 10 × 10 m; ley francesa de 1795</td></tr>
          <tr><td><a href="/origen-de-la-hectarea/">Hectárea</a></td><td>10.000 m²</td><td>Cien áreas: un cuadrado de 100 × 100 m</td></tr>
          <tr><td><a href="${conv}?a=1&u=km2">Kilómetro cuadrado</a></td><td>100 ha</td><td>Un cuadrado de 1 × 1 km</td></tr>
          <tr><td><a href="/cuanto-es-un-acre/">Acre</a></td><td>4.046,86 m²</td><td>Lo que araba una yunta de bueyes en un día</td></tr>
          <tr><td><a href="/cuanto-es-una-fanega/">Fanega de tierra</a></td><td>6.439,56 m² (Castilla)</td><td>La tierra que se siembra con una fanega de grano</td></tr>
          <tr><td><a href="${conv}?a=536.6&u=m2">Celemín</a></td><td>536,6 m² (Castilla)</td><td>La doceava parte de la fanega</td></tr>
          <tr><td><a href="${conv}?a=1000&u=m2">Decárea o dunam</a></td><td>1.000 m²</td><td>La medida del campo en Grecia, Turquía y Oriente Medio</td></tr>
          <tr><td><a href="${conv}?a=1&u=mi2">Milla cuadrada</a></td><td>259 ha</td><td>640 acres: la cuadrícula del catastro de EE. UU.</td></tr>
          <tr><td><a href="${conv}?a=1&u=ft2">Pie cuadrado</a></td><td>0,0929 m²</td><td>La de los pisos en Estados Unidos</td></tr>
          <tr><td><a href="/hectarea-campo-de-futbol/">Campo de fútbol</a></td><td>~0,71 ha</td><td>105 × 68 m: la unidad informal de las noticias</td></tr>
        </tbody>
      </table>

      <h2>La tierra se medía en días de trabajo</h2>
      <p>
        Con las distancias medimos primero con el cuerpo: el pie, el palmo, el paso. Con la tierra
        se hizo algo más inteligente: medirla por lo que <b>rinde</b>. A un campesino le daba igual
        cuántos pies cuadrados tenía su finca; lo que quería saber era cuánto tardaba en ararla y
        cuánto grano necesitaba para sembrarla. Así que las unidades de superficie de casi todo el
        mundo son, en el fondo, <b>jornadas de trabajo</b>.
      </p>
      <p>
        El <b>acre</b> es la tierra que una yunta de bueyes podía arar en un día. El alemán
        <i>Morgen</i> («mañana») es lo que se araba en una mañana. La <b>yugada</b> castellana, lo
        que labraba una yunta en una jornada. El <i>feddan</i> egipcio, unos 4.200 m², lo que araba
        un par de bueyes. Nuestra <b>fanega</b> cambia el arado por la siembra, pero es la misma
        idea: medir la tierra por el trabajo que da. Con distinto idioma, en medio mundo.
      </p>

      <h2>El acre: un surco largo por una cadena de ancho</h2>
      <p>
        El acre inglés tiene una forma concreta, y es la de un campo arado. Su largo es un
        <b>furlong</b> (660 pies, 201 metros), el <i>furrow long</i>: lo que avanzaba la yunta antes
        de tener que dar la vuelta y descansar. Su ancho es una <b>cadena</b> (66 pies, 20 metros).
        660 × 66 = <b>43.560 pies cuadrados</b>. Un estatuto inglés de hacia el año 1300 ya lo
        describía así: cuarenta perchas de largo por cuatro de ancho.
      </p>
      <p>
        Por eso el acre no es un número redondo en ningún sistema: son 4.840 yardas cuadradas y,
        desde que la yarda se definió en metros en <b>1959</b>, <b>4.046,8564224 metros
        cuadrados</b> exactos, unas 0,4 hectáreas. Hacen falta <b>640 acres</b> para una
        <a href="${conv}?a=1&u=mi2">milla cuadrada</a> (259 hectáreas), y esa es la cuadrícula con la
        que Estados Unidos parceló todo el Medio Oeste: lo que se ve desde el avión al cruzar el
        país son millas cuadradas de un catastro dibujado con regla.
      </p>
      <p>
        El Reino Unido dejó de usar el acre como unidad legal de comercio el 1 de octubre de 1995,
        aunque los agricultores y las inmobiliarias lo siguen usando. En Estados Unidos sigue siendo
        la unidad de la tierra, y hasta finales de 2022 convivían allí dos acres distintos —el
        internacional y el topográfico— que se diferenciaban en unos 160 centímetros cuadrados.
        La historia entera, con la tabla de acres a hectáreas, está en
        <a href="/cuanto-es-un-acre/">¿cuánto es un acre?</a>
      </p>

      <h2>La fanega: una medida de siembra</h2>
      <p>
        La fanega empezó siendo una medida de <b>capacidad</b>: unos 55,5 litros de grano. La
        <b>fanega de tierra</b> es la tierra que se siembra con una fanega de grano, y aquí está la
        trampa: no se siembra igual en una vega de regadío que en un secano pedregoso, así que la
        fanega de tierra cambiaba según la provincia, el cultivo y la calidad del suelo.
      </p>
      <table class="equiv-table">
        <thead><tr><th>Fanega de tierra</th><th>Metros cuadrados</th><th>En hectáreas</th></tr></thead>
        <tbody>
          <tr><td>Albacete</td><td>7.005,69 m²</td><td>0,70 ha</td></tr>
          <tr><td>Murcia</td><td>6.707,88 m²</td><td>0,67 ha</td></tr>
          <tr><td>Castilla (marco real)</td><td><a href="${conv}?a=6439.56&u=m2">6.439,56 m²</a></td><td>0,64 ha</td></tr>
          <tr><td>Córdoba</td><td>6.121,23 m²</td><td>0,61 ha</td></tr>
          <tr><td>Sevilla</td><td>5.944,72 m²</td><td>0,59 ha</td></tr>
          <tr><td>Canarias (Tenerife)</td><td>5.248,29 m²</td><td>0,52 ha</td></tr>
          <tr><td>Toledo</td><td>4.697,07 m²</td><td>0,47 ha</td></tr>
          <tr><td>Madrid</td><td><a href="${conv}?a=3423.81&u=m2">3.423,81 m²</a></td><td>0,34 ha</td></tr>
          <tr><td>Valencia (hanegada)</td><td>831,10 m²</td><td>0,08 ha</td></tr>
        </tbody>
      </table>
      <p>
        Entre la fanega de Albacete y la hanegada valenciana hay un factor de <b>más de ocho</b>. Y
        sin embargo la fanega sigue viva: muchas lindes que siguen vigentes se trazaron en fanegas,
        y en las compraventas rurales de media España se sigue hablando de «una finca de diez
        fanegas». Si te pasa, pregunta siempre de qué fanega se trata antes de convertir. La tabla
        completa por provincias, y la fanegada de Colombia, están en
        <a href="/cuanto-es-una-fanega/">¿cuánto es una fanega de tierra?</a>
      </p>

      <h2>La hectárea: la única que no salió del campo</h2>
      <p>
        La hectárea es la rara de la familia. No mide lo que alguien ara ni lo que alguien siembra:
        es <b>geometría pura</b>. La ley francesa del 18 de germinal del año III (el
        <b>7 de abril de 1795</b>) creó el <b>área</b>, del latín <i>area</i>, «superficie»: un
        cuadrado de 10 × 10 metros, 100 m². La hectárea son cien áreas, un cuadrado de
        <b>100 × 100 metros</b>, y se eligió porque era el escalón cómodo entre el metro cuadrado,
        demasiado pequeño para una finca, y el kilómetro cuadrado, demasiado grande. La historia
        completa, con el «área» que en 1793 medía una hectárea, está en
        <a href="/origen-de-la-hectarea/">el origen de la hectárea</a>.
      </p>
      <p>
        Curiosamente, <b>la hectárea no es una unidad del Sistema Internacional</b>: la unidad SI de
        superficie es el metro cuadrado. Pero es tan útil que nadie ha conseguido jubilarla. En
        España el Real Decreto 2032/2009 la recoge entre las unidades legales, y es la unidad de la
        tierra en toda la Unión Europea, en Australia, en Canadá y, oficialmente, también en el
        Reino Unido. Solo Estados Unidos y Myanmar se quedan con el acre.
      </p>
      <p>
        Su gran defecto es que no se puede imaginar. Nadie ha visto nunca «una hectárea» suelta, y
        por eso las noticias la traducen a <a href="/hectarea-campo-de-futbol/">campos de
        fútbol</a> (una hectárea son 1,4 campos) y por eso existe esta web: para dibujarla encima
        de un sitio que conozcas.
      </p>

      <h2>Y esto, ¿cuánto es en cosas reales?</h2>
      <p>
        Las hectáreas se entienden mejor puestas encima de algo:
        <a href="/cuantas-hectareas-ocupa-una-planta-solar/">una planta solar</a> ocupa unas 2
        hectáreas por megavatio; <a href="/cuanto-ocupan-centros-datos-aws-aragon/">los centros de
        datos de AWS en Aragón</a> ocuparán unas 800; y
        <a href="/hectareas-quemadas-incendios-espana/">lo que arde cada verano en España</a> se
        cuenta en decenas de miles. Para escalas intermedias, mira cómo son
        <a href="/100-hectareas/">100 hectáreas</a> o <a href="/1000-hectareas/">1.000
        hectáreas</a> dibujadas sobre el mapa.
      </p>

      <h2>Preguntas frecuentes sobre las unidades de superficie</h2>
      <dl class="faq">
        <dt>¿Cuáles son las unidades de superficie?</dt>
        <dd>En el sistema métrico, el <b>metro cuadrado</b> y sus múltiplos: el área (100 m²), la
          <a href="/">hectárea</a> (10.000 m²) y el kilómetro cuadrado (100 ha). En el
          sistema anglosajón, el pie cuadrado, la yarda cuadrada, el
          <a href="${conv}?a=1&u=acre">acre</a> (4.046,86 m²) y la milla cuadrada (259 ha). En
          España aún se usan unidades agrarias tradicionales como la fanega y el celemín.</dd>

        <dt>¿Cuántos metros cuadrados tiene una hectárea?</dt>
        <dd>Una hectárea tiene <a href="${conv}?a=1&u=ha">10.000 metros cuadrados</a>: es un
          cuadrado de 100 × 100 metros, o cien áreas. Un kilómetro cuadrado son 100 hectáreas.</dd>

        <dt>¿Cuánto es un acre en hectáreas?</dt>
        <dd>Un acre son <a href="/cuanto-es-un-acre/">0,4047 hectáreas</a> (4.046,86 metros
          cuadrados), y una hectárea son 2,471 acres. Nació como la tierra que una yunta de bueyes
          araba en un día: un furlong de largo por una cadena de ancho.</dd>

        <dt>¿Cuánto es una fanega de tierra?</dt>
        <dd>Depende de la zona: la fanega castellana de marco real son
          <a href="/cuanto-es-una-fanega/">6.439,56 metros cuadrados</a> (0,64 hectáreas), pero en
          Madrid eran 3.424 m², en Sevilla 5.945 y en Valencia 831. Es la tierra que se
          siembra con una fanega de grano, y por eso cambiaba con el suelo y el cultivo.</dd>

        <dt>¿De dónde viene la hectárea?</dt>
        <dd>Del <a href="/origen-de-la-hectarea/">sistema métrico francés</a>. Una ley del 7 de abril de 1795 creó el área, un cuadrado
          de 10 × 10 metros, y la hectárea son cien áreas: un cuadrado de 100 × 100 metros. No es una
          unidad del Sistema Internacional, pero en España es una unidad legal y es la unidad de la
          tierra en toda la Unión Europea.</dd>

        <dt>¿Por qué casi todas las unidades de tierra son distintas?</dt>
        <dd>Porque casi todas medían trabajo y no espacio: el acre y la yugada son lo que araba una
          yunta en un día, el Morgen alemán lo que se araba en una mañana y la fanega la tierra que
          se sembraba con una fanega de grano. Como el rendimiento cambiaba con el suelo, la medida
          también. La hectárea es la excepción: es geometría pura.</dd>
      </dl>
      <p>
        ¿Quieres el número y ya? Usa el <a href="${conv}">conversor de superficies</a>. ¿Quieres
        verlo? Escribe cualquier cantidad en el <a href="/">Hectareómetro</a> y se dibuja a escala
        sobre tu ciudad, o <a href="/medir-superficie/">mide una superficie</a> dibujándola tú en el
        mapa. Y si te interesa de dónde salen el metro, la milla o la legua, sigue por
        <a href="/unidades-de-distancia/">las unidades de distancia</a>.
      </p>`;
  return {
    key: 'unidades-superficie', lang: 'es', ha: 1,
    family: 'hectareas', published: '2026-10-14', modified: '2026-11-13',
    slug: 'unidades-de-superficie',
    path: AREA_UNITS_ALTERNATES.es, alternates: AREA_UNITS_ALTERNATES,
    presetExtra: ' var PRESET_ZOOM = 17; var PRESET_LAT = 40.4155; var PRESET_LON = -3.7074;',
    title: 'Unidades de superficie: hectárea, acre, fanega y de dónde vienen | Hectareómetro',
    description: 'Una hectárea son 10.000 m², un acre 4.046,86 y una fanega depende de la provincia. La tabla de todas las unidades de superficie y por qué casi todas miden un día de trabajo, menos la hectárea.',
    h1: 'Hectárea, acre y fanega: por qué la tierra se mide en jornadas de trabajo',
    intro,
    question: '¿Cuáles son las unidades de superficie?',
    answer: 'En el sistema métrico, el metro cuadrado y sus múltiplos: el área (100 m²), la hectárea (10.000 m²) y el kilómetro cuadrado (100 ha). En el sistema anglosajón, el pie cuadrado, la yarda cuadrada, el acre (4.046,86 m²) y la milla cuadrada (259 ha). En España aún se usan unidades agrarias tradicionales como la fanega y el celemín.',
    faqs: [
      { q: '¿Cuáles son las unidades de superficie?', a: 'En el sistema métrico, el metro cuadrado y sus múltiplos: el área (100 m²), la hectárea (10.000 m²) y el kilómetro cuadrado (100 ha). En el sistema anglosajón, el pie cuadrado, la yarda cuadrada, el acre (4.046,86 m²) y la milla cuadrada (259 ha). En España aún se usan unidades agrarias tradicionales como la fanega y el celemín.' },
      { q: '¿Cuántos metros cuadrados tiene una hectárea?', a: 'Una hectárea tiene 10.000 metros cuadrados: es un cuadrado de 100 × 100 metros, o cien áreas. Un kilómetro cuadrado son 100 hectáreas.' },
      { q: '¿Cuánto es un acre en hectáreas?', a: 'Un acre son 0,4047 hectáreas (4.046,86 metros cuadrados), y una hectárea son 2,471 acres. Nació como la tierra que una yunta de bueyes araba en un día: un furlong de largo por una cadena de ancho.' },
      { q: '¿Cuánto es una fanega de tierra?', a: 'Depende de la zona: la fanega castellana de marco real son 6.439,56 metros cuadrados (0,64 hectáreas), pero en Madrid eran 3.424 m², en Sevilla 5.945 y en Valencia 831. Es la tierra que se siembra con una fanega de grano, y por eso cambiaba con el suelo y el cultivo.' },
      { q: '¿De dónde viene la hectárea?', a: 'Del sistema métrico francés. Una ley del 7 de abril de 1795 creó el área, un cuadrado de 10 × 10 metros, y la hectárea son cien áreas: un cuadrado de 100 × 100 metros. No es una unidad del Sistema Internacional, pero en España es una unidad legal y es la unidad de la tierra en toda la Unión Europea.' },
      { q: '¿Por qué casi todas las unidades de tierra son distintas?', a: 'Porque casi todas medían trabajo y no espacio: el acre y la yugada son lo que araba una yunta en un día, el Morgen alemán lo que se araba en una mañana y la fanega la tierra que se sembraba con una fanega de grano. Como el rendimiento cambiaba con el suelo, la medida también. La hectárea es la excepción: es geometría pura.' },
    ],
    linkLabel: 'Las unidades de superficie',
  };
  }

  // English mirror (universal topic). Leads with the acre, which is what the
  // English reader actually uses; the fanega stays as the Spanish example of a
  // unit that measures sowing. Preset: 1 ha over Trafalgar Square.
  const conv = '/en/hectares-to-square-meters/';
  const sq = 'lat=51.5080&lon=-0.1281&z=17';
  const intro = `      <p>
        <b>A hectare is 10,000 square metres</b>: a square 100 metres on each side. An acre is
        4,046.86 square metres, about 0.4 hectares. A Spanish <i>fanega</i> depends on who you
        ask: 6,439.56 m² in Castile, 3,424 in Madrid, 831 in Valencia. All three measure land, but
        only one of them came from a ruler; the other two came from <b>a day's work</b>. That is
        the whole story of area units.
      </p>
      <p>
        The map above draws <b>one hectare</b> over Trafalgar Square. Compare it with
        <a href="/en/?ha=0.4047&${sq}">one acre</a>, less than half of it. This article is part of
        the series on where units come from, together with
        <a href="/en/distance-units/">the distance units</a>. If you only want the number, the
        <a href="${conv}">area converter</a> does it instantly.
      </p>

      <h2>Every area unit at a glance</h2>
      <p>
        Each row takes you to the conversion already done or to the area drawn on the map:
      </p>
      <table class="equiv-table">
        <thead><tr><th>Unit</th><th>How much</th><th>Where it comes from</th></tr></thead>
        <tbody>
          <tr><td><a href="${conv}?a=1&u=m2">Square metre</a></td><td>1 m²</td><td>The International System unit</td></tr>
          <tr><td><a href="${conv}?a=100&u=m2">Are</a></td><td>100 m²</td><td>A 10 × 10 m square; French law of 1795</td></tr>
          <tr><td><a href="/en/origin-of-the-hectare/">Hectare</a></td><td>10,000 m²</td><td>A hundred ares: a 100 × 100 m square</td></tr>
          <tr><td><a href="${conv}?a=1&u=km2">Square kilometre</a></td><td>100 ha</td><td>A 1 × 1 km square</td></tr>
          <tr><td><a href="/en/how-big-is-an-acre/">Acre</a></td><td>4,046.86 m²</td><td>What a team of oxen could plough in a day</td></tr>
          <tr><td><a href="${conv}?a=1&u=mi2">Square mile</a></td><td>259 ha</td><td>640 acres: the grid of the US land survey</td></tr>
          <tr><td><a href="${conv}?a=1&u=ft2">Square foot</a></td><td>0.0929 m²</td><td>How US and UK homes are sold</td></tr>
          <tr><td><a href="${conv}?a=1&u=yd2">Square yard</a></td><td>0.836 m²</td><td>Carpets, turf and old British land plans</td></tr>
          <tr><td><a href="${conv}?a=1000&u=m2">Decare or dunam</a></td><td>1,000 m²</td><td>Farmland in Greece, Turkey and the Middle East</td></tr>
          <tr><td><a href="${conv}?a=6439.56&u=m2"><i>Fanega</i> (Castile)</a></td><td>6,439.56 m²</td><td>The land you can sow with a <i>fanega</i> of grain</td></tr>
          <tr><td><a href="/en/hectare-football-field/">Football pitch</a></td><td>~0.71 ha</td><td>105 × 68 m: the informal unit of the news</td></tr>
        </tbody>
      </table>

      <h2>Land was measured in days of work</h2>
      <p>
        For distances we first measured with the body: the foot, the hand, the pace. Land got
        something cleverer: it was measured by what it <b>yields</b>. A farmer did not care how
        many square feet his field had; he wanted to know how long it took to plough and how much
        seed it needed. So almost every land unit in the world is, underneath, <b>a working
        day</b>.
      </p>
      <p>
        The <b>acre</b> is the land a team of oxen could plough in a day. The German
        <i>Morgen</i> ("morning") is what could be ploughed in a morning. The Spanish
        <i>yugada</i> is what a yoke of oxen worked in a day. The Egyptian <i>feddan</i>, about
        4,200 m², is what a pair of oxen ploughed. The Spanish <i>fanega</i> swaps the plough for
        the seed, but the idea is the same: measure land by the work it takes. One idea, many
        languages.
      </p>

      <h2>The acre: one furrow long, one chain wide</h2>
      <p>
        The English acre has a shape, and it is the shape of a ploughed strip. Its length is a
        <b>furlong</b> (660 feet, 201 metres) — the <i>furrow long</i>, how far the oxen went before
        they had to turn and rest. Its width is a <b>chain</b> (66 feet, 20 metres). 660 × 66 =
        <b>43,560 square feet</b>. An English statute from around the year 1300 already described
        it that way: forty perches long by four wide.
      </p>
      <p>
        That is why the acre is not a round number in any system: it is 4,840 square yards and,
        since the yard was defined in metres in <b>1959</b>, exactly <b>4,046.8564224 square
        metres</b>. It takes <b>640 acres</b> to make a <a href="${conv}?a=1&u=mi2">square mile</a>
        (259 hectares), and that is the grid the United States used to parcel out the whole
        Midwest: what you see from a plane crossing the country is square miles of a land survey
        drawn with a ruler.
      </p>
      <p>
        The acre was never one thing, either. The <b>Irish acre</b> was 6,560 m² and the
        <b>Scottish acre</b> about 5,080, both built on longer local perches. The UK stopped using
        the acre as a primary unit for trade on 1 October 1995, although farmers and estate agents
        never let go of it. In the United States it is still the land unit, and until the end of
        2022 two slightly different acres coexisted there — the international one and the survey
        one — about 160 square centimetres apart. The whole story, with an acres to hectares
        table, is in <a href="/en/how-big-is-an-acre/">how big is an acre?</a>
      </p>

      <h2>The fanega: a unit of sowing</h2>
      <p>
        Spain's traditional land unit shows the same logic even more clearly. The <i>fanega</i>
        was first a measure of <b>volume</b>, about 55.5 litres of grain. A <i>fanega de
        tierra</i> is the land you can sow with one <i>fanega</i> of grain — and there is the catch:
        you do not sow an irrigated valley like a stony dry field, so the land fanega changed with
        the province, the crop and the soil. Castile's was 6,439.56 m², Seville's 5,945,
        Madrid's 3,424 and Valencia's just 831: a factor of almost eight between neighbours. It is still
        heard in rural land sales in Spain today.
      </p>

      <h2>The hectare: the only one that did not come from a field</h2>
      <p>
        The hectare is the odd one out. It does not measure what somebody ploughs or sows: it is
        <b>pure geometry</b>. The French law of 18 Germinal Year III (<b>7 April 1795</b>) created
        the <b>are</b>, from the Latin <i>area</i>: a 10 × 10 metre square, 100 m². A hectare is a
        hundred ares, a <b>100 × 100 metre</b> square, chosen because it was the convenient step
        between the square metre, too small for a farm, and the square kilometre, too big. The
        whole story, including the "are" that was a hectare in 1793, is in
        <a href="/en/origin-of-the-hectare/">the origin of the hectare</a>.
      </p>
      <p>
        Oddly, <b>the hectare is not an SI unit</b>: the SI unit of area is the square metre. But
        it is so useful that nobody has managed to retire it. It is the legal land unit across the
        European Union, Australia, Canada, New Zealand, South Africa and, officially, the United
        Kingdom. Only the United States and Myanmar stick with the acre.
      </p>
      <p>
        Its great weakness is that nobody can picture it. Nobody has ever seen "a hectare" on its
        own, which is why the news translates it into <a href="/en/hectare-football-field/">football
        pitches</a> (a hectare is 1.4 of them) — and why this website exists: to draw it over a
        place you know.
      </p>

      <h2>So how big is that in real things?</h2>
      <p>
        Hectares make more sense laid over something familiar: see
        <a href="/en/1-hectare/">one hectare</a>, <a href="/en/100-hectares/">100 hectares</a> or
        <a href="/en/1000-hectares/">1,000 hectares</a> drawn to scale on the map, and compare them
        with a <a href="/en/hectare-football-field/">football pitch</a>.
      </p>

      <h2>Frequently asked questions about area units</h2>
      <dl class="faq">
        <dt>What are the units of area?</dt>
        <dd>In the metric system, the <b>square metre</b> and its multiples: the are (100 m²), the
          <a href="/en/1-hectare/">hectare</a> (10,000 m²) and the square kilometre (100 ha). In the
          imperial and US systems, the square foot, the square yard, the
          <a href="${conv}?a=1&u=acre">acre</a> (4,046.86 m²) and the square mile (259 ha).</dd>

        <dt>How many square metres are in a hectare?</dt>
        <dd>A hectare is <a href="${conv}?a=1&u=ha">10,000 square metres</a>: a square 100 metres on
          each side, or a hundred ares. A square kilometre is 100 hectares.</dd>

        <dt>How many hectares is an acre?</dt>
        <dd>An acre is <a href="/en/how-big-is-an-acre/">0.4047 hectares</a> (4,046.86 square metres),
          and a hectare is 2.471 acres. It began as the land a team of oxen could plough in a day:
          one furlong long by one chain wide.</dd>

        <dt>Why is an acre 43,560 square feet?</dt>
        <dd>Because it is a furlong (660 feet) by a chain (66 feet): the shape of a strip of
          ploughed land, as long as the oxen could pull a furrow before resting. 660 × 66 = 43,560.
          Since 1959 that is exactly 4,046.8564224 square metres.</dd>

        <dt>Where does the hectare come from?</dt>
        <dd>From the <a href="/en/origin-of-the-hectare/">French metric system</a>. A law of 7 April 1795 created the are, a 10 × 10 metre
          square, and the hectare is a hundred ares: a 100 × 100 metre square. It is not an SI unit,
          but it is the legal land unit across the European Union and most of the world.</dd>

        <dt>Why are old land units all different?</dt>
        <dd>Because they measured work, not space: the acre and the Spanish yugada were what a team
          of oxen ploughed in a day, the German Morgen what could be ploughed in a morning, and the
          Spanish fanega the land sown with a fanega of grain. As the yield changed with the soil,
          so did the unit. The hectare is the exception: it is pure geometry.</dd>
      </dl>
      <p>
        Just want the number? Use the <a href="${conv}">area converter</a>. Want to see it? Type any
        amount into the <a href="/en/">Hectareometer</a> and it is drawn to scale over your own city,
        or <a href="/en/measure-area/">measure an area</a> by drawing it on the map yourself. And if
        you want to know where the metre, the mile and the foot come from, carry on with
        <a href="/en/distance-units/">the distance units</a>.
      </p>`;
  return {
    key: 'unidades-superficie', lang: 'en', ha: 1,
    family: 'hectareas', published: '2026-10-14', modified: '2026-11-13',
    slug: 'area-units',
    path: AREA_UNITS_ALTERNATES.en, alternates: AREA_UNITS_ALTERNATES,
    presetExtra: ' var PRESET_ZOOM = 17; var PRESET_LAT = 51.5080; var PRESET_LON = -0.1281;',
    title: 'Area units: hectare, acre and where they come from | Hectareometer',
    description: 'A hectare is 10,000 m², an acre 4,046.86 m², and a Spanish fanega depends on the province. Every area unit in one table, and why almost all of them measure a day of work, except the hectare.',
    h1: 'Hectare, acre and fanega: why land was measured in days of work',
    intro,
    question: 'What are the units of area?',
    answer: 'In the metric system, the square metre and its multiples: the are (100 m²), the hectare (10,000 m²) and the square kilometre (100 ha). In the imperial and US systems, the square foot, the square yard, the acre (4,046.86 m²) and the square mile (259 ha).',
    faqs: [
      { q: 'What are the units of area?', a: 'In the metric system, the square metre and its multiples: the are (100 m²), the hectare (10,000 m²) and the square kilometre (100 ha). In the imperial and US systems, the square foot, the square yard, the acre (4,046.86 m²) and the square mile (259 ha).' },
      { q: 'How many square metres are in a hectare?', a: 'A hectare is 10,000 square metres: a square 100 metres on each side, or a hundred ares. A square kilometre is 100 hectares.' },
      { q: 'How many hectares is an acre?', a: 'An acre is 0.4047 hectares (4,046.86 square metres), and a hectare is 2.471 acres. It began as the land a team of oxen could plough in a day: one furlong long by one chain wide.' },
      { q: 'Why is an acre 43,560 square feet?', a: 'Because it is a furlong (660 feet) by a chain (66 feet): the shape of a strip of ploughed land, as long as the oxen could pull a furrow before resting. 660 × 66 = 43,560. Since 1959 that is exactly 4,046.8564224 square metres.' },
      { q: 'Where does the hectare come from?', a: 'From the French metric system. A law of 7 April 1795 created the are, a 10 × 10 metre square, and the hectare is a hundred ares: a 100 × 100 metre square. It is not an SI unit, but it is the legal land unit across the European Union and most of the world.' },
      { q: 'Why are old land units all different?', a: 'Because they measured work, not space: the acre and the Spanish yugada were what a team of oxen ploughed in a day, the German Morgen what could be ploughed in a morning, and the Spanish fanega the land sown with a fanega of grain. As the yield changed with the soil, so did the unit. The hectare is the exception: it is pure geometry.' },
    ],
    linkLabel: 'Area units',
  };
}

// ¿Cuánto es un acre? Bilingual spoke of /unidades-de-superficie/ (series «El
// origen de las unidades», slot 2026-10-24). Answer-first title and H1 (plan
// B5 of the 22-oct traffic report): the figure goes in the title, and the
// acres → hectares table links to the numeric landings, which are the pages
// that actually win the click. Preset: a one-acre circle (0,4047 ha, 35,9 m
// radius) over the pitch of the Santiago Bernabéu (Wembley in English), so the
// «algo más de medio campo de fútbol» is visible at a glance.
// Data validated 2026-11-11 (web):
// - International acre = 4.046,8564224 m² = 43.560 ft² = 4.840 yd² = one chain
//   by one furlong (66 × 660 ft) = 10 square chains; 640 acres = 1 sq mile;
//   US survey acre 4.046,8726 m² (+162 cm², 4 ppm), retired 31-dec-2022 (NIST);
//   Irish acre 7.840 yd² = 6.555 m², Scottish ~5.080 m²; used today in the US,
//   UK, Canada, Ireland, India, Pakistan, Ghana and much of the Caribbean.
//   https://en.wikipedia.org/wiki/Acre · https://www.nist.gov/pml/us-surveyfoot
// - Old English æcer, cognate with Latin ager and Greek agrós
//   (https://en.wiktionary.org/wiki/acre); a team of eight oxen in one day;
//   furlong = furh + lang (https://en.wikipedia.org/wiki/Furlong); "40 perches
//   in length and 4 in breadth" is the Composition of Yards and Perches, of
//   uncertain date (1266-1303, usually «c. 1300») — NOT the Statutum de
//   Admensuratione Terrae of 1305, which is a different statute.
//   https://en.wikipedia.org/wiki/Composition_of_Yards_and_Perches
// - Gunter's chain, 1620: 66 ft, 100 links. https://en.wikipedia.org/wiki/Gunter%27s_chain
// - UK: not authorised for trade from 1-oct-1995 (Units of Measurement
//   Regulations 1994, SI 1994/2867); supplementary use still allowed.
//   https://www.legislation.gov.uk/uksi/1994/2867/made
// - PLSS: Land Ordinance of 1785, township 6 × 6 miles = 36 sections of 640
//   acres; Homestead Act of 20-may-1862, 160 acres.
//   https://en.wikipedia.org/wiki/Public_Land_Survey_System · https://en.wikipedia.org/wiki/Homestead_Acts
// - Forty acres and a mule: Sherman's Special Field Orders No. 15, 16-jan-1865;
//   the mule is not in the order; reversed by Andrew Johnson in 1865.
//   https://en.wikipedia.org/wiki/Forty_acres_and_a_mule
// - Iugerum 240 × 120 Roman feet ≈ 2.523 m²; feddan ≈ 4.200 m²; Morgen.
//   https://en.wikipedia.org/wiki/Jugerum · https://en.wikipedia.org/wiki/Feddan
// - American football field 360 × 160 ft = 1,32 acres; tennis doubles court
//   23,77 × 10,97 m; acre-foot = 1.233,48 m³ = 325.851 US gal
//   (https://en.wikipedia.org/wiki/Acre-foot); Central Park 843 acres; Hyde
//   Park 350; Vatican City 44 ha = 109 acres (conventional figure); Hundred
//   Acre Wood ← Five Hundred Acre Wood, Ashdown Forest
//   (https://en.wikipedia.org/wiki/Hundred_Acre_Wood); DLE «acre»: «Medida
//   inglesa de superficie equivalente a 40 áreas y 47 centiáreas»
//   (https://dle.rae.es/acre).
const ACRE_ALTERNATES = {
  es: '/cuanto-es-un-acre/',
  en: '/en/how-big-is-an-acre/',
};

function acreArticle(lang) {
  const es = lang === 'es';
  if (es) {
  const conv = '/hectareas-a-metros-cuadrados/';
  const hub = '/unidades-de-superficie/';
  const pitch = 'lat=40.45306&lon=-3.68835&z=18';
  const intro = `      <p>
        <b>Un acre son 4.046,86 metros cuadrados</b>, es decir, <b>0,4047 hectáreas</b>: algo más
        de medio campo de fútbol. Al revés, una hectárea son 2,47 acres. Es la unidad con la que
        se mide la tierra en Estados Unidos y, de manera informal, en el Reino Unido, Canadá o la
        India, así que aparece cada vez que una noticia habla de un rancho, un incendio en
        California o una finca en venta.
      </p>
      <p>
        El círculo del mapa es <b><a href="/?ha=0.4047&${pitch}">un acre</a></b> dibujado sobre el
        césped del Santiago Bernabéu: tapa poco más de la mitad del campo. Arrástralo hasta tu
        calle para compararlo con algo que conozcas. Este artículo forma parte de
        <a href="${hub}">las unidades de superficie y de dónde vienen</a>; si solo quieres el
        número, el <a href="${conv}?a=1&u=acre">conversor de superficies</a> pasa acres a
        hectáreas, metros cuadrados o lo que haga falta.
      </p>

      <h2>Un acre en cosas que conoces</h2>
      <ul class="examples-list">
        <li>El <b>57 % de un campo de fútbol</b> de 105 × 68 metros. Dicho al revés: un campo
          de fútbol son 1,76 acres.</li>
        <li>Un <b>cuadrado de 63,6 metros de lado</b>, o un círculo de 35,9 metros de radio, que
          es lo que dibuja el mapa.</li>
        <li>Unas <b>15 pistas y media de tenis</b> (cada pista de dobles mide 23,77 × 10,97
          metros).</li>
        <li>Tres cuartas partes de un campo de fútbol americano contando las zonas de anotación
          (que mide 1,32 acres).</li>
        <li>Menos de la mitad de <a href="/">una hectárea</a>: en una hectárea caben
          casi dos acres y medio.</li>
      </ul>

      <h2>De acres a hectáreas: la tabla rápida</h2>
      <p>
        Para pasar de acres a hectáreas se multiplica por 0,4047 (o, de cabeza, se divide entre
        dos y medio). Las cifras redondas llevan a la superficie dibujada sobre el mapa:
      </p>
      <table class="equiv-table">
        <thead><tr><th>Acres</th><th>Hectáreas</th><th>Para hacerse una idea</th></tr></thead>
        <tbody>
          <tr><td><a href="${conv}?a=1&u=acre">1 acre</a></td><td>0,40 ha</td><td>Algo más de medio campo de fútbol</td></tr>
          <tr><td>5 acres</td><td>2,02 ha</td><td>Como <a href="/2-hectareas/">2 hectáreas</a></td></tr>
          <tr><td>10 acres</td><td>4,05 ha</td><td>Como <a href="/4-hectareas/">4 hectáreas</a></td></tr>
          <tr><td>50 acres</td><td>20,2 ha</td><td>Como <a href="/20-hectareas/">20 hectáreas</a></td></tr>
          <tr><td><a href="/?ha=40.47">100 acres</a></td><td>40,5 ha</td><td>El bosque de Winnie the Pooh</td></tr>
          <tr><td>160 acres</td><td>64,7 ha</td><td>La parcela que regalaba la Homestead Act</td></tr>
          <tr><td>250 acres</td><td>101 ha</td><td>Como <a href="/100-hectareas/">100 hectáreas</a></td></tr>
          <tr><td>500 acres</td><td>202 ha</td><td>Como <a href="/200-hectareas/">200 hectáreas</a>: casi todo Mónaco</td></tr>
          <tr><td><a href="${conv}?a=1&u=mi2">640 acres</a></td><td>259 ha</td><td>Una milla cuadrada exacta</td></tr>
          <tr><td>1.000 acres</td><td>405 ha</td><td>Como <a href="/400-hectareas/">400 hectáreas</a></td></tr>
          <tr><td>2.500 acres</td><td>1.012 ha</td><td>Como <a href="/1000-hectareas/">1.000 hectáreas</a></td></tr>
        </tbody>
      </table>

      <h2>De dónde sale: un día de arado</h2>
      <p>
        El acre no nació como una figura geométrica sino como una <b>jornada de trabajo</b>: la
        tierra que una yunta de bueyes podía arar en un día. La palabra viene del inglés antiguo
        <i>æcer</i>, «campo abierto», pariente del latín <i>ager</i> y del griego <i>agrós</i>, la
        misma raíz de «agricultura».
      </p>
      <p>
        Esa jornada tenía una forma concreta, la de una tira de arado. De largo, un
        <b>furlong</b> (660 pies, <a href="/distancias/?d=201&u=m">201 metros</a>), el
        <i>furrow long</i> o «largo de surco»: lo que avanzaban los bueyes antes de parar a
        descansar y dar la vuelta. De ancho, una <b>cadena</b> (66 pies, 20 metros). Dar la vuelta
        a un arado tirado por ocho bueyes era lo más incómodo del día, así que los campos se
        hacían largos y estrechos. Un estatuto inglés de hacia el año 1300 ya lo fija así:
        cuarenta perchas de largo por cuatro de ancho.
      </p>
      <p>
        De ahí sale el número raro: 660 × 66 = <b>43.560 pies cuadrados</b>, o 4.840 yardas
        cuadradas. En 1620 el matemático Edmund Gunter inventó la cadena de agrimensor de 66
        pies y 100 eslabones precisamente para que las cuentas salieran solas: <b>diez cadenas
        cuadradas son un acre</b>. Y como la milla tiene ocho furlongs
        (<a href="/que-es-una-milla/">por eso mide 5.280 pies</a>), en una milla cuadrada caben
        exactamente 640 acres.
      </p>

      <h2>Por qué mide 4.046,8564224 m² exactos</h2>
      <p>
        El acre se define a partir de la yarda, y desde el acuerdo internacional de <b>1959</b> la
        yarda mide exactamente 0,9144 metros. Así que el acre, sin haber cambiado nunca de tamaño
        sobre el terreno, pasó a ser un número métrico con diez cifras: 4.046,8564224 m². Hasta
        finales de 2022 Estados Unidos mantuvo además un segundo acre, el topográfico, basado en
        el <a href="/de-donde-viene-el-pie/">pie de agrimensura</a>: era unos 160 centímetros
        cuadrados más grande, una diferencia de cuatro partes por millón que solo importaba al
        medir estados enteros.
      </p>

      <h2>El acre que cuadriculó Estados Unidos</h2>
      <p>
        Estados Unidos parceló casi todo su territorio al oeste de los Apalaches con una regla:
        la Land Ordinance de 1785 lo dividió en <i>townships</i> de seis por seis millas y cada
        uno en 36 <b>secciones de una milla cuadrada, 640 acres</b>. Esa cuadrícula es la que se
        ve desde el avión al cruzar el Medio Oeste.
      </p>
      <p>
        La Homestead Act de 1862 entregaba a cada colono un cuarto de sección:
        <b>160 acres</b>, unas <a href="/?ha=64.75">65 hectáreas</a>. Y la promesa más famosa de
        la historia del país se hizo en acres: los «cuarenta acres y una mula» de la orden del
        general Sherman del 16 de enero de 1865 para las familias liberadas de la esclavitud: hasta
        40 acres por familia, unas 16 hectáreas. La mula no figura en la orden (el ejército
        prestó algunas después), y el presidente Andrew Johnson la revocó ese mismo año.
      </p>

      <h2>No todos los acres miden lo mismo</h2>
      <p>
        Como toda unidad que mide trabajo, el acre cambiaba con el terreno. El acre irlandés tenía
        7.840 yardas cuadradas (unos 6.555 m²) y el escocés rondaba los 5.080 m². Y la misma idea
        existe en medio mundo: el <i>iugerum</i> romano (unos 2.500 m²) era lo que araba una yunta
        en un día, el <i>Morgen</i> alemán lo que se araba en una mañana y el <i>feddan</i> egipcio
        (4.200 m²) lo que labraba un par de bueyes. En España su pariente es
        <a href="/cuanto-es-una-fanega/">la fanega de tierra</a>, que no mide un día de arado sino
        una siembra, y por eso varía todavía más.
      </p>
      <p>
        La excepción es <a href="/origen-de-la-hectarea/">la hectárea</a>, que no salió del campo sino de una
        ley: un cuadrado de 100 × 100 metros. Un acre es el 40 % de una hectárea.
      </p>

      <h2>Dónde se sigue usando</h2>
      <p>
        En <b>Estados Unidos</b> es la unidad oficial de la tierra: fincas, parques nacionales e
        incendios forestales se cuentan en acres. En el <b>Reino Unido</b> dejó de ser unidad
        legal para el comercio el 1 de octubre de 1995, pero agricultores e inmobiliarias la
        siguen usando a diario. También sobrevive en Canadá, Irlanda, la India, Pakistán, Ghana y
        buena parte del Caribe. El diccionario de la RAE la recoge como «medida inglesa de
        superficie equivalente a 40 áreas y 47 centiáreas».
      </p>
      <p>
        Del acre sale además una unidad de agua: el <b>acre-pie</b>, el volumen que cubre un acre
        con un pie de profundidad, <a href="/litros/?l=1&u=acft">1.233 metros cúbicos</a>. Es la
        unidad en la que se miden los embalses y los derechos de riego del oeste de Estados
        Unidos, igual que aquí usamos el
        <a href="/cuanto-es-un-hectometro-cubico/">hectómetro cúbico</a>.
      </p>

      <h2>Acres famosos</h2>
      <ul class="examples-list">
        <li><b>Central Park</b>: 843 acres, <a href="/300-hectareas/">341 hectáreas</a>.</li>
        <li><b>El Bosque de los Cien Acres</b> de Winnie the Pooh: 100 acres serían
          <a href="/?ha=40.47">40,5 hectáreas</a>. El bosque real en el que se inspira, en
          Ashdown Forest (East Sussex), se llama Five Hundred Acre Wood: 202 hectáreas.</li>
        <li><b>La Ciudad del Vaticano</b>: unos 109 acres, 44 hectáreas.</li>
        <li><b>Hyde Park</b>, en Londres: 350 acres, 142 hectáreas.</li>
      </ul>

      <h2>Preguntas frecuentes sobre el acre</h2>
      <dl class="faq">
        <dt>¿Cuánto es un acre en metros cuadrados?</dt>
        <dd>Un acre son <a href="${conv}?a=1&u=acre">4.046,86 metros cuadrados</a> (exactamente
          4.046,8564224 m²). Equivale a un cuadrado de 63,6 metros de lado, o a 43.560 pies
          cuadrados.</dd>

        <dt>¿Cuánto es un acre en hectáreas?</dt>
        <dd>Un acre son 0,4047 hectáreas, y <a href="/">una hectárea</a> son 2,471
          acres. Para convertir de cabeza, divide los acres entre dos y medio: 100 acres son unas
          40 hectáreas.</dd>

        <dt>¿Cuántos campos de fútbol es un acre?</dt>
        <dd>Un acre es el 57 % de <a href="/hectarea-campo-de-futbol/">un campo de fútbol</a>
          reglamentario de 105 × 68 metros: algo más de medio campo. Un campo de fútbol entero
          son 1,76 acres.</dd>

        <dt>¿Qué es más grande, un acre o una hectárea?</dt>
        <dd>La hectárea, casi dos veces y media más: una hectárea tiene 10.000 m² y un acre
          4.046,86 m². Un acre es aproximadamente el 40 % de una hectárea.</dd>

        <dt>¿Por qué un acre tiene 43.560 pies cuadrados?</dt>
        <dd>Porque es un furlong (660 pies) por una cadena (66 pies): la forma de una tira de
          tierra arada, tan larga como los bueyes aguantaban sin descansar. 660 × 66 = 43.560. Era
          la tierra que una yunta araba en un día.</dd>

        <dt>¿Dónde se usa el acre?</dt>
        <dd>Sobre todo en Estados Unidos, donde es la unidad oficial de la tierra. En el Reino
          Unido dejó de ser unidad legal de comercio en 1995, pero se sigue usando en el campo y
          en las inmobiliarias, igual que en Canadá, la India o Pakistán. En España y en el resto
          de la Unión Europea la tierra se mide en hectáreas.</dd>
      </dl>
      <p>
        ¿Quieres ver cualquier cantidad de acres? Pásala a hectáreas con el
        <a href="${conv}?a=1&u=acre">conversor de superficies</a> y escríbela en el
        <a href="/">Hectareómetro</a>: se dibuja a escala sobre tu ciudad. O
        <a href="/medir-superficie/">mide una finca</a> dibujándola tú en el mapa. La historia
        completa —la hectárea, el acre, la fanega y por qué casi todas miden un día de trabajo—
        está en <a href="${hub}">las unidades de superficie</a>.
      </p>`;
  return {
    key: 'cuanto-es-un-acre', lang: 'es', ha: 0.4047,
    family: 'hectareas', published: '2026-10-24', modified: '2026-11-13',
    slug: 'cuanto-es-un-acre',
    path: ACRE_ALTERNATES.es, alternates: ACRE_ALTERNATES,
    presetExtra: ' var PRESET_ZOOM = 18; var PRESET_LAT = 40.45306; var PRESET_LON = -3.68835;',
    title: 'Un acre son 4.047 m² (0,40 hectáreas): míralo sobre un campo de fútbol | Hectareómetro',
    description: 'Un acre son 4.046,86 m², 0,4047 hectáreas: algo más de medio campo de fútbol. Tabla de acres a hectáreas, de dónde sale (un día de arado con bueyes) y por qué tiene 43.560 pies cuadrados.',
    h1: 'Un acre son 4.047 m²: algo más de medio campo de fútbol',
    intro,
    question: '¿Cuánto es un acre en metros cuadrados?',
    answer: 'Un acre son 4.046,86 metros cuadrados (exactamente 4.046,8564224 m²). Equivale a un cuadrado de 63,6 metros de lado, o a 43.560 pies cuadrados.',
    faqs: [
      { q: '¿Cuánto es un acre en metros cuadrados?', a: 'Un acre son 4.046,86 metros cuadrados (exactamente 4.046,8564224 m²). Equivale a un cuadrado de 63,6 metros de lado, o a 43.560 pies cuadrados.' },
      { q: '¿Cuánto es un acre en hectáreas?', a: 'Un acre son 0,4047 hectáreas, y una hectárea son 2,471 acres. Para convertir de cabeza, divide los acres entre dos y medio: 100 acres son unas 40 hectáreas.' },
      { q: '¿Cuántos campos de fútbol es un acre?', a: 'Un acre es el 57 % de un campo de fútbol reglamentario de 105 × 68 metros: algo más de medio campo. Un campo de fútbol entero son 1,76 acres.' },
      { q: '¿Qué es más grande, un acre o una hectárea?', a: 'La hectárea, casi dos veces y media más: una hectárea tiene 10.000 m² y un acre 4.046,86 m². Un acre es aproximadamente el 40 % de una hectárea.' },
      { q: '¿Por qué un acre tiene 43.560 pies cuadrados?', a: 'Porque es un furlong (660 pies) por una cadena (66 pies): la forma de una tira de tierra arada, tan larga como los bueyes aguantaban sin descansar. 660 × 66 = 43.560. Era la tierra que una yunta araba en un día.' },
      { q: '¿Dónde se usa el acre?', a: 'Sobre todo en Estados Unidos, donde es la unidad oficial de la tierra. En el Reino Unido dejó de ser unidad legal de comercio en 1995, pero se sigue usando en el campo y en las inmobiliarias, igual que en Canadá, la India o Pakistán. En España y en el resto de la Unión Europea la tierra se mide en hectáreas.' },
    ],
    linkLabel: '¿Cuánto es un acre?',
  };
  }

  // English mirror (universal topic, and the highest-volume query of the
  // block). Leads with square feet, which is what the English reader knows;
  // preset over the Wembley pitch.
  const conv = '/en/hectares-to-square-meters/';
  const hub = '/en/area-units/';
  const pitch = 'lat=51.55603&lon=-0.27959&z=18';
  const intro = `      <p>
        <b>An acre is 43,560 square feet</b>: 4,046.86 square metres, or <b>0.4047 hectares</b>.
        That is a little over half a football pitch, or about three quarters of an American
        football field. Going the other way, a hectare is 2.47 acres. It is how land is measured
        in the United States and, informally, in the UK, Canada and India.
      </p>
      <p>
        The circle on the map is <b><a href="/en/?ha=0.4047&${pitch}">one acre</a></b> drawn on the
        Wembley pitch: it covers just over half of it. Drag it to your own street to compare it
        with a place you know. This article is part of
        <a href="${hub}">area units and where they come from</a>; if you only want the number, the
        <a href="${conv}?a=1&u=acre">area converter</a> turns acres into hectares, square metres
        or square feet.
      </p>

      <h2>An acre in things you know</h2>
      <ul class="examples-list">
        <li><b>57% of a football (soccer) pitch</b> of 105 × 68 metres. The other way round, a
          pitch is 1.76 acres.</li>
        <li><b>About 76% of an American football field</b> including the end zones (the full
          field is 1.32 acres), or 91% of the field between the goal lines.</li>
        <li>A <b>square 208.7 feet (63.6 metres) on each side</b>, or a circle with a radius of
          117.8 feet (35.9 metres), which is what the map draws.</li>
        <li>About <b>15 and a half tennis courts</b> (a doubles court is 78 × 36 feet).</li>
        <li>Less than half of <a href="/en/1-hectare/">a hectare</a>: almost two and a half acres
          fit in one hectare.</li>
      </ul>

      <h2>Acres to hectares: the quick table</h2>
      <p>
        To turn acres into hectares, multiply by 0.4047 (or, in your head, divide by two and a
        half). The round figures link to that area drawn on a map:
      </p>
      <table class="equiv-table">
        <thead><tr><th>Acres</th><th>Hectares</th><th>To picture it</th></tr></thead>
        <tbody>
          <tr><td><a href="${conv}?a=1&u=acre">1 acre</a></td><td>0.40 ha</td><td>A little over half a football pitch</td></tr>
          <tr><td><a href="/en/5-acres/">5 acres</a></td><td>2.02 ha</td><td>Like <a href="/en/2-hectares/">2 hectares</a></td></tr>
          <tr><td><a href="/en/10-acres/">10 acres</a></td><td>4.05 ha</td><td>Like <a href="/en/4-hectares/">4 hectares</a></td></tr>
          <tr><td>50 acres</td><td>20.2 ha</td><td>Like <a href="/en/20-hectares/">20 hectares</a></td></tr>
          <tr><td><a href="/en/100-acres/">100 acres</a></td><td>40.5 ha</td><td>Winnie-the-Pooh's wood</td></tr>
          <tr><td>160 acres</td><td>64.7 ha</td><td>A Homestead Act claim</td></tr>
          <tr><td>250 acres</td><td>101 ha</td><td>Like <a href="/en/100-hectares/">100 hectares</a></td></tr>
          <tr><td>500 acres</td><td>202 ha</td><td>Like <a href="/en/200-hectares/">200 hectares</a>: almost all of Monaco</td></tr>
          <tr><td><a href="${conv}?a=1&u=mi2">640 acres</a></td><td>259 ha</td><td>Exactly one square mile</td></tr>
          <tr><td><a href="/en/1000-acres/">1,000 acres</a></td><td>405 ha</td><td>Like <a href="/en/400-hectares/">400 hectares</a></td></tr>
          <tr><td>2,500 acres</td><td>1,012 ha</td><td>Like <a href="/en/1000-hectares/">1,000 hectares</a></td></tr>
        </tbody>
      </table>

      <h2>Where it comes from: a day's ploughing</h2>
      <p>
        The acre did not start as a shape but as a <b>day of work</b>: the land a team of oxen
        could plough in one day. The word comes from Old English <i>æcer</i>, "open field", a
        cousin of Latin <i>ager</i> and Greek <i>agros</i> — the same root as "agriculture".
      </p>
      <p>
        That day's work had a definite shape, a ploughed strip. Its length was a <b>furlong</b>
        (660 feet, <a href="/en/distances/?d=201&u=m">201 metres</a>), the <i>furrow long</i>: how
        far the oxen pulled before they stopped to rest and turn. Its width was a <b>chain</b> (66
        feet, 20 metres). Turning a plough drawn by eight oxen was the hardest part of the day, so
        fields were made long and narrow. An English statute of around 1300 already puts it that
        way: forty perches long by four wide.
      </p>
      <p>
        Hence the odd number: 660 × 66 = <b>43,560 square feet</b>, or 4,840 square yards. In
        1620 the mathematician Edmund Gunter designed the 66-foot, 100-link surveyor's chain so
        that the sums did themselves: <b>ten square chains make an acre</b>. And because a mile
        is eight furlongs (<a href="/en/what-is-a-mile/">which is why it has 5,280 feet</a>), a
        square mile holds exactly 640 acres.
      </p>

      <h2>Why it is exactly 4,046.8564224 m²</h2>
      <p>
        The acre is defined from the yard, and since the international agreement of <b>1959</b>
        the yard has been exactly 0.9144 metres. So the acre, without ever changing size on the
        ground, became a ten-digit metric number: 4,046.8564224 m². Until the end of 2022 the
        United States also kept a second acre, the survey acre, based on the
        <a href="/en/where-the-foot-comes-from/">survey foot</a>: it was about 25 square inches
        larger, a difference of four parts per million that only mattered when measuring whole
        states.
      </p>

      <h2>The acre that drew the grid of America</h2>
      <p>
        The United States parcelled out most of its land west of the Appalachians with a ruler:
        the Land Ordinance of 1785 divided it into townships six miles square, each split into 36
        <b>sections of one square mile, 640 acres</b>. That grid is what you see from the plane
        when you fly over the Midwest.
      </p>
      <p>
        The Homestead Act of 1862 gave each settler a quarter section: <b>160 acres</b>, about
        <a href="/en/?ha=64.75">65 hectares</a>. And the most famous broken promise in the
        country's history was made in acres: the "forty acres and a mule" of General Sherman's
        field order of 16 January 1865 for families freed from slavery — up to 40 acres each,
        about 16 hectares. The mule is not in the order (the army lent some later), and President
        Andrew Johnson reversed it that same year.
      </p>

      <h2>Not every acre is the same size</h2>
      <p>
        Like every unit that measures work, the acre changed with the ground. The Irish acre was
        7,840 square yards (about 6,555 m²) and the Scottish acre about 5,080 m². The same idea
        turns up across half the world: the Roman <i>iugerum</i> (about 2,500 m²) was what a yoke
        of oxen ploughed in a day, the German <i>Morgen</i> what could be ploughed in a morning,
        and the Egyptian <i>feddan</i> (4,200 m²) what a pair of oxen could work.
      </p>
      <p>
        The exception is <a href="/en/origin-of-the-hectare/">the hectare</a>, which came not from the field
        but from a law: a square 100 metres on each side. An acre is 40% of a hectare.
      </p>

      <h2>Where it is still used</h2>
      <p>
        In the <b>United States</b> it is the standard unit of land: farms, national parks and
        wildfires are all counted in acres. In the <b>United Kingdom</b> it stopped being a legal
        unit for trade on 1 October 1995, yet farmers and estate agents still use it every day. It
        also survives in Canada, Ireland, India, Pakistan, Ghana and much of the Caribbean. Almost
        everywhere else, land is measured in hectares.
      </p>
      <p>
        The acre also gave us a unit of water: the <b>acre-foot</b>, the volume that covers one
        acre to a depth of one foot — <a href="/en/liters/?l=1&u=acft">325,851 US gallons</a>, or
        1,233 cubic metres. It is how reservoirs and irrigation rights are measured across the
        American West.
      </p>

      <h2>Famous acres</h2>
      <ul class="examples-list">
        <li><b>Central Park</b>: 843 acres, <a href="/en/300-hectares/">341 hectares</a>.</li>
        <li><b>The Hundred Acre Wood</b> of Winnie-the-Pooh: 100 acres would be
          <a href="/en/?ha=40.47">40.5 hectares</a>. The real wood behind it, in Ashdown Forest,
          East Sussex, is the Five Hundred Acre Wood: 202 hectares.</li>
        <li><b>Vatican City</b>: about 109 acres, 44 hectares.</li>
        <li><b>Hyde Park</b>, London: 350 acres, 142 hectares.</li>
      </ul>

      <h2>Frequently asked questions about the acre</h2>
      <dl class="faq">
        <dt>How big is an acre?</dt>
        <dd>An acre is 43,560 square feet, or <a href="${conv}?a=1&u=acre">4,046.86 square
          metres</a> (0.4047 hectares). As a square it is 208.7 feet (63.6 metres) on each side:
          a little over half a football pitch.</dd>

        <dt>How many acres are in a hectare?</dt>
        <dd><a href="/en/1-hectare/">A hectare</a> is 2.471 acres, and an acre is 0.4047 hectares.
          To convert in your head, divide acres by two and a half: 100 acres is about 40
          hectares.</dd>

        <dt>How many football fields is an acre?</dt>
        <dd>An acre is 57% of a standard <a href="/en/hectare-football-field/">football (soccer)
          pitch</a> of 105 × 68 metres, and about 76% of an American football field including the
          end zones. A soccer pitch is 1.76 acres; an American football field is 1.32 acres.</dd>

        <dt>Which is bigger, an acre or a hectare?</dt>
        <dd>The hectare, by almost two and a half times: a hectare is 10,000 m² and an acre is
          4,046.86 m². An acre is roughly 40% of a hectare.</dd>

        <dt>Why is an acre 43,560 square feet?</dt>
        <dd>Because it is a furlong (660 feet) by a chain (66 feet): the shape of a strip of
          ploughed land, as long as the oxen could pull a furrow before resting. 660 × 66 = 43,560.
          It was the land a team of oxen ploughed in a day.</dd>

        <dt>How many acres are in a square mile?</dt>
        <dd>Exactly 640. A mile is eight furlongs and an acre is one furlong by a tenth of a
          furlong, so a square mile holds 8 × 80 = 640 acres, which is 259 hectares.</dd>
      </dl>
      <p>
        Want to see any number of acres? Turn it into hectares with the
        <a href="${conv}?a=1&u=acre">area converter</a> and type it into the
        <a href="/en/">Hectareometer</a>: it is drawn to scale over your own city. Or
        <a href="/en/measure-area/">measure a plot</a> by drawing it on the map yourself. The
        whole story — the hectare, the acre and why almost every land unit measures a day of
        work — is in <a href="${hub}">area units</a>.
      </p>`;
  return {
    key: 'cuanto-es-un-acre', lang: 'en', ha: 0.4047,
    family: 'hectareas', published: '2026-10-24', modified: '2026-12-02',
    slug: 'how-big-is-an-acre',
    path: ACRE_ALTERNATES.en, alternates: ACRE_ALTERNATES,
    presetExtra: ' var PRESET_ZOOM = 18; var PRESET_LAT = 51.55603; var PRESET_LON = -0.27959;',
    title: 'How big is an acre? 43,560 sq ft (0.40 hectares), drawn on a football pitch | Hectareometer',
    description: 'An acre is 43,560 square feet: 4,046.86 m² or 0.4047 hectares, a little over half a football pitch. Acres to hectares table, where it comes from (a day of ploughing with oxen) and why the number is so odd.',
    h1: 'An acre is 43,560 square feet: a little over half a football pitch',
    intro,
    question: 'How big is an acre?',
    answer: 'An acre is 43,560 square feet, or 4,046.86 square metres (0.4047 hectares). As a square it is 208.7 feet (63.6 metres) on each side: a little over half a football pitch.',
    faqs: [
      { q: 'How big is an acre?', a: 'An acre is 43,560 square feet, or 4,046.86 square metres (0.4047 hectares). As a square it is 208.7 feet (63.6 metres) on each side: a little over half a football pitch.' },
      { q: 'How many acres are in a hectare?', a: 'A hectare is 2.471 acres, and an acre is 0.4047 hectares. To convert in your head, divide acres by two and a half: 100 acres is about 40 hectares.' },
      { q: 'How many football fields is an acre?', a: 'An acre is 57% of a standard football (soccer) pitch of 105 × 68 metres, and about 76% of an American football field including the end zones. A soccer pitch is 1.76 acres; an American football field is 1.32 acres.' },
      { q: 'Which is bigger, an acre or a hectare?', a: 'The hectare, by almost two and a half times: a hectare is 10,000 m² and an acre is 4,046.86 m². An acre is roughly 40% of a hectare.' },
      { q: 'Why is an acre 43,560 square feet?', a: 'Because it is a furlong (660 feet) by a chain (66 feet): the shape of a strip of ploughed land, as long as the oxen could pull a furrow before resting. 660 × 66 = 43,560. It was the land a team of oxen ploughed in a day.' },
      { q: 'How many acres are in a square mile?', a: 'Exactly 640. A mile is eight furlongs and an acre is one furlong by a tenth of a furlong, so a square mile holds 8 × 80 = 640 acres, which is 259 hectares.' },
    ],
    linkLabel: 'How big is an acre?',
  };
}

// ¿Cuánto es una fanega de tierra? Spanish-only spoke of /unidades-de-superficie/
// (Hispanic unit, rule of the series; slot 2026-11-03). Answer-first title and
// H1, and a fanegas → hectáreas table that links to the numeric landings.
// Preset: a one-fanega circle (0,644 ha, 45,3 m radius) over the Plaza Mayor
// de Salamanca, which measures almost exactly one fanega de marco real: sides
// of 82,60 / 80,60 / 81,60 / 75,69 m, about 6.400 m² without the arcades
// (https://es.wikipedia.org/wiki/Plaza_Mayor_de_Salamanca).
// Data validated 2026-11-11 (web):
// - Fanega de tierra de marco real = 9.216 varas cuadradas = 576 estadales
//   cuadrados (24 × 24 estadales of 4 varas) = 64 áreas 39 centiáreas 56 dm²
//   = 6.439,56 m². Real Orden of 9-dec-1852, official equivalences table,
//   which is also the source of every provincial value in the article.
//   https://www.cem.es/sites/default/files/2019-11/00000458recurso.pdf
//   The DLE prints «64,596 áreas» (6.459,6 m²) for the same 576 estadales,
//   which does not match its own aranzada (4.472 m² = 400 estadales) nor its
//   celemín (537 m²): the article gives the official figure and says so.
//   https://dle.rae.es/fanega · https://dle.rae.es/aranzada
// - Etymology (DLE): ár. hisp. faníqa 'medida de áridos', ár. clás. fanīqah
//   'saco para acarrear tierra'. Documented as a capacity measure in 1164 and
//   as a land measure in 1274 (Corominas, via Escalona Molina, «Estadal»,
//   Junta de Andalucía 2009). The link with Arabic faddān that es.wikipedia
//   gives has NO source: not used.
//   https://www.juntadeandalucia.es/export/drupaljda/1337160964Estadal_baja.pdf
// - Capacity: 55,5 l = 12 celemines of 4,625 l; wheat ≈ 43-44 kg, barley ≈
//   32-33 kg per fanega. Subdivisions of the land fanega: 12 celemines
//   (536,63 m²) of 4 cuartillos (134,16 m²); aranzada = 400 estadales
//   cuadrados = 4.471,92 m²; yugada = 50 fanegas ≈ 32,2 ha (DLE).
// - Fanega de puño or de sembradura: the land sown with one fanega of wheat
//   (DLE); 12 celemines of wheat or 18 of barley on first-quality land
//   (Sánchez Salazar, Boletín del Instituto de Estudios Giennenses); Cuenca
//   3.000-6.000 m² by land quality, extremes of 280 m² (Guriezo) and 111.389 m²
//   (Orce, third-class dry land) in the Catastro de Ensenada (Escalona).
//   https://dialnet.unirioja.es/descarga/articulo/1197514.pdf
// - Metric system: Ley de Pesas y Medidas of 19-jul-1849; after several
//   postponements, generally compulsory from 1-jul-1880.
//   https://www.cem.es/sites/default/files/2021-12/Evolucion%20metrologia%20Espa%C3%B1a.pdf
// - Colombia: fanegada = 100 × 100 varas of 0,80 m = 6.400 m², still used in
//   Cundinamarca, Boyacá and Valle del Cauca. Mexico: fanega de sembradura de
//   maíz ≈ 3,57 ha (von Wobeser, UNAM). Peru: fanegada ≈ 2,9 ha.
//   https://es.wikipedia.org/wiki/Hanegada
//   https://historicas.unam.mx/publicaciones/publicadigital/libros/formacion_hacienda/04_fhec06_glosario.pdf
// - Quijote I, 9: the translator is paid «dos arrobas de pasas y dos fanegas
//   de trigo».
const FANEGA_PATH = '/cuanto-es-una-fanega/';
const FANEGA_M2 = 6439.56;

function fanegaArticle() {
  const conv = '/hectareas-a-metros-cuadrados/';
  const hub = '/unidades-de-superficie/';
  const plaza = 'lat=40.96503&lon=-5.66405&z=18';
  const intro = `      <p>
        <b>Una fanega de tierra castellana son 6.439,56 metros cuadrados</b>: 0,644 hectáreas, o
        el 90 % de un campo de fútbol. Es la fanega «de marco real», la oficial de Castilla. Pero
        la respuesta honrada es <b>depende de dónde esté la finca</b>: en Madrid una fanega son
        3.424 m², en Sevilla 5.945, en Albacete 7.006 y en Valencia, donde se llama hanegada,
        solo 831. Antes de convertir fanegas a hectáreas hay que saber de qué fanega se habla.
      </p>
      <p>
        El círculo del mapa es <b><a href="/?ha=0.644&${plaza}">una fanega de marco real</a></b>
        sobre la Plaza Mayor de Salamanca, que mide casi exactamente eso: unos 6.400 m² sin contar
        los soportales. Arrástralo hasta tu pueblo para verlo sobre un sitio que conozcas. Este
        artículo forma parte de <a href="${hub}">las unidades de superficie y de dónde vienen</a>;
        su pariente más cercano es <a href="/cuanto-es-un-acre/">el acre</a>, que mide un día de
        arado, mientras que la fanega mide una siembra.
      </p>

      <h2>Una fanega en cosas que conoces</h2>
      <ul class="examples-list">
        <li>Un <b>cuadrado de 80,25 metros de lado</b>: 24 estadales por 24.</li>
        <li>El <b>90 % de un campo de fútbol</b> de 105 × 68 metros.</li>
        <li>La <b>Plaza Mayor de Salamanca</b> entera (unos 6.400 m²).</li>
        <li>Algo menos de dos tercios de <a href="/">una hectárea</a>: en una hectárea
          cabe una fanega y media (1,55).</li>
        <li>Un acre y medio largo: una fanega son 1,59 <a href="/cuanto-es-un-acre/">acres</a>.</li>
      </ul>

      <h2>De fanegas a hectáreas: la tabla rápida</h2>
      <p>
        Con la fanega de marco real (6.439,56 m²), para pasar a hectáreas se multiplica por 0,644.
        Si tu fanega es otra, usa los metros cuadrados de la tabla por provincias de más abajo.
      </p>
      <table class="equiv-table">
        <thead><tr><th>Fanegas (marco real)</th><th>Hectáreas</th><th>Para hacerse una idea</th></tr></thead>
        <tbody>
          <tr><td><a href="${conv}?a=6439.56&u=m2">1 fanega</a></td><td>0,64 ha</td><td>La Plaza Mayor de Salamanca</td></tr>
          <tr><td>3 fanegas</td><td>1,93 ha</td><td>Casi <a href="/2-hectareas/">2 hectáreas</a></td></tr>
          <tr><td>5 fanegas</td><td>3,22 ha</td><td>Como <a href="/3-hectareas/">3 hectáreas</a></td></tr>
          <tr><td><a href="/?ha=6.44">10 fanegas</a></td><td>6,44 ha</td><td>Nueve campos de fútbol</td></tr>
          <tr><td>15 fanegas</td><td>9,66 ha</td><td>Casi <a href="/10-hectareas/">10 hectáreas</a></td></tr>
          <tr><td>30 fanegas</td><td>19,3 ha</td><td>Como <a href="/20-hectareas/">20 hectáreas</a></td></tr>
          <tr><td>50 fanegas</td><td>32,2 ha</td><td>Una yugada: algo más de <a href="/30-hectareas/">30 hectáreas</a></td></tr>
          <tr><td><a href="/?ha=64.4">100 fanegas</a></td><td>64,4 ha</td><td>Más que la Ciudad del Vaticano</td></tr>
          <tr><td>150 fanegas</td><td>96,6 ha</td><td>Casi <a href="/100-hectareas/">100 hectáreas</a></td></tr>
          <tr><td>300 fanegas</td><td>193 ha</td><td>Casi <a href="/200-hectareas/">200 hectáreas</a></td></tr>
        </tbody>
      </table>

      <h2>No es una superficie: es una siembra</h2>
      <p>
        La fanega fue primero una medida de <b>capacidad</b> para el grano: unos 55,5 litros en
        Castilla, repartidos en doce celemines. Una fanega de trigo pesa unos 43 o 44 kilos; una de
        cebada, más ligera, unos 32. La palabra viene del árabe hispánico <i>faníqa</i>,
        «medida de áridos», y esta de un término que significaba «saco para acarrear tierra»: está
        documentada como medida de grano desde 1164.
      </p>
      <p>
        La <b>fanega de tierra</b> llegó un siglo después y es exactamente lo que suena: la tierra
        que se siembra con una fanega de grano. Un documento de 1274 habla ya de «doce hanegas
        sembradura de heredat». Por eso se la llamaba también <b>fanega de sembradura</b> o
        <b>fanega de puño</b>.
      </p>
      <p>
        Y ahí está la trampa. En una vega buena el grano se echa espeso y en un secano pobre se
        echa ralo, así que la misma fanega de trigo cubría mucha más tierra mala que buena. En
        Cuenca la fanega de puño iba de 3.000 a 6.000 m² según la calidad del suelo. Cuando el
        Catastro de Ensenada preguntó a cada pueblo, a mediados del siglo XVIII, qué medidas de
        tierra usaba y cuántas varas tenían, hubo pueblos que contestaron que no tenían medida
        fija y que contaban por la semilla. Las fanegas locales documentadas van de los 280 m² de
        Guriezo (Cantabria) a los 111.389 m² de la fanega de secano de tercera de Orce (Granada).
      </p>

      <h2>La fanega oficial: 576 estadales cuadrados</h2>
      <p>
        Para poner orden, Castilla fijó una fanega geométrica, la de <b>marco real</b>: un cuadrado
        de 24 estadales de lado. Como el estadal son cuatro varas (3,34 metros), salen
        <b>576 estadales cuadrados</b>, o 9.216 varas cuadradas. Cuando España adoptó el sistema
        métrico, la tabla oficial de equivalencias de 1852 la tradujo a 64 áreas, 39 centiáreas y
        56 decímetros cuadrados: <b>6.439,56 m²</b>.
      </p>
      <p>
        Un aviso, porque te lo vas a encontrar: el diccionario de la RAE dice que esos mismos 576
        estadales equivalen a «64,596 áreas», es decir, 6.459,6 m², y media internet lo repite. La
        cifra no cuadra con la vara legal ni con el propio diccionario, que da 4.472 m² a la
        aranzada de 400 estadales. La equivalencia oficial es 6.439,56 m². La diferencia son veinte
        metros cuadrados por fanega: poco para una conversación, bastante para una escritura.
      </p>
      <p>
        La fanega se dividía igual que la de grano: en <b>doce celemines</b> de 537 m², y cada
        celemín en cuatro cuartillos de 134 m². Hacia arriba, cincuenta fanegas eran una
        <b>yugada</b>, algo más de 32 hectáreas.
      </p>

      <h2>Cuánto mide una fanega en cada provincia</h2>
      <p>
        Estas son las equivalencias oficiales de 1852, la tabla que el Estado publicó para pasar
        al sistema métrico las medidas de cada provincia. Dentro de una misma provincia podía
        haber además fanegas locales distintas, así que para una escritura concreta manda siempre
        lo que diga el documento o el catastro del municipio.
      </p>
      <table class="equiv-table">
        <thead><tr><th>Provincia</th><th>Fanega de tierra</th><th>En hectáreas</th></tr></thead>
        <tbody>
          <tr><td>Albacete</td><td>7.005,69 m²</td><td>0,70 ha</td></tr>
          <tr><td>Murcia</td><td>6.707,88 m²</td><td>0,67 ha</td></tr>
          <tr><td>Badajoz, Cáceres, Salamanca, Burgos, Ciudad Real, Cuenca, Cádiz, Cantabria, Granada y Almería (marco real)</td><td><a href="${conv}?a=6439.56&u=m2">6.439,56 m²</a></td><td>0,64 ha</td></tr>
          <tr><td>Jaén</td><td>6.262,78 m²</td><td>0,63 ha</td></tr>
          <tr><td>Córdoba</td><td>6.121,23 m²</td><td>0,61 ha</td></tr>
          <tr><td>Málaga</td><td>6.037,09 m²</td><td>0,60 ha</td></tr>
          <tr><td>Sevilla</td><td>5.944,72 m²</td><td>0,59 ha</td></tr>
          <tr><td>Canarias (fanegada de Tenerife)</td><td>5.248,29 m²</td><td>0,52 ha</td></tr>
          <tr><td>Toledo (fanega de 500 estadales)</td><td>4.697,07 m²</td><td>0,47 ha</td></tr>
          <tr><td>Ávila</td><td>3.930,40 m²</td><td>0,39 ha</td></tr>
          <tr><td>Huelva</td><td>3.689,33 m²</td><td>0,37 ha</td></tr>
          <tr><td>Gipuzkoa</td><td>3.432,79 m²</td><td>0,34 ha</td></tr>
          <tr><td>Madrid</td><td><a href="${conv}?a=3423.81&u=m2">3.423,81 m²</a></td><td>0,34 ha</td></tr>
          <tr><td>Zamora</td><td>3.353,94 m²</td><td>0,34 ha</td></tr>
          <tr><td>Guadalajara</td><td>3.105,50 m²</td><td>0,31 ha</td></tr>
          <tr><td>Álava</td><td>2.510,71 m²</td><td>0,25 ha</td></tr>
          <tr><td>Soria</td><td>2.235,96 m²</td><td>0,22 ha</td></tr>
          <tr><td>La Rioja</td><td>1.901,96 m²</td><td>0,19 ha</td></tr>
          <tr><td>Teruel</td><td>1.117,98 m²</td><td>0,11 ha</td></tr>
          <tr><td>Valencia y Castellón (hanegada)</td><td><a href="${conv}?a=831.0964&u=m2">831,10 m²</a></td><td>0,08 ha</td></tr>
          <tr><td>Huesca</td><td>715,18 m²</td><td>0,07 ha</td></tr>
        </tbody>
      </table>
      <p>
        Entre la fanega de Albacete y la de Huesca hay un factor de <b>casi diez</b>. Y no todas
        las provincias usaban fanegas: Galicia medía en <b>ferrados</b> (de 437 a 640 m²),
        Asturias en <b>días de bueyes</b> (1.258 m²), Navarra en <b>robadas</b> (898 m²),
        Valladolid y Segovia en <b>obradas</b>, y las huertas de Murcia y Almería en
        <b>tahúllas</b> de 1.118 m². Granada, además de la de marco real, tenía una fanega local
        de secano de unos 4.697 m².
      </p>

      <h2>La fanegada de Colombia y otras fanegas de América</h2>
      <p>
        La fanega cruzó el Atlántico y allí también cambió. En <b>Colombia</b> la
        <b>fanegada</b> es un cuadrado de 100 × 100 varas de 80 centímetros: 80 × 80 metros,
        <b><a href="${conv}?a=6400&u=m2">6.400 m²</a></b> exactos, 0,64 hectáreas. Es la que
        sigue apareciendo hoy en los anuncios de fincas de Cundinamarca, Boyacá o el Valle del
        Cauca: una finca de 350 fanegadas son 224 hectáreas.
      </p>
      <p>
        En <b>México</b> la fanega de sembradura de maíz era mucho mayor, unas 3,57 hectáreas.
        En <b>Perú</b> la fanegada rondaba las 2,9 hectáreas. Y en Chile o Argentina la fanega se quedó en lo que fue al principio: una
        medida de grano.
      </p>

      <h2>¿Se sigue usando?</h2>
      <p>
        Legalmente, no: la Ley de Pesas y Medidas del 19 de julio de 1849 adoptó el sistema métrico
        y, después de varias prórrogas, fue obligatoria de forma general desde el 1 de julio de
        1880. Desde entonces la tierra se escritura en <a href="/">hectáreas</a>, áreas y
        centiáreas.
      </p>
      <p>
        En la práctica, la fanega sigue viva en el campo. Muchas lindes se trazaron en fanegas, las
        escrituras antiguas las citan, y en media España se sigue hablando de «una finca de diez
        fanegas» o de un olivar de tantos celemines. Si te pasa en una compraventa, la regla es
        sencilla: pregunta <b>de qué fanega</b> hablan y pide la superficie en metros cuadrados del
        catastro. Con la de marco real, diez fanegas son 6,44 hectáreas; con la de Madrid, 3,42.
      </p>
      <p>
        Y sigue viva en los libros. En el capítulo IX del Quijote, Cervantes paga al morisco que le
        traduce el manuscrito con «dos arrobas de pasas y dos fanegas de trigo»: unos 87 kilos de
        grano, o la semilla para sembrar una hectárea larga.
      </p>

      <h2>Preguntas frecuentes sobre la fanega</h2>
      <dl class="faq">
        <dt>¿Cuántos metros cuadrados tiene una fanega de tierra?</dt>
        <dd>La fanega castellana de marco real tiene
          <a href="${conv}?a=6439.56&u=m2">6.439,56 metros cuadrados</a>: un cuadrado de 80,25
          metros de lado. Pero cambia según la provincia: 3.424 m² en Madrid, 5.945 en Sevilla,
          7.006 en Albacete y 831 en Valencia.</dd>

        <dt>¿Cuántas fanegas tiene una hectárea?</dt>
        <dd><a href="/">Una hectárea</a> son 1,55 fanegas de marco real, y una fanega
          son 0,644 hectáreas. Con la fanega de Madrid, de 3.424 m², una hectárea son 2,92
          fanegas.</dd>

        <dt>¿Cuánto son 10 fanegas de tierra en hectáreas?</dt>
        <dd>Con la fanega de marco real, 10 fanegas son 6,44 hectáreas (64.396 m²), unos nueve
          campos de fútbol. Con la fanega de Madrid serían 3,42 hectáreas y con la hanegada
          valenciana, 0,83.</dd>

        <dt>¿Por qué la fanega mide distinto en cada provincia?</dt>
        <dd>Porque no nació como una superficie, sino como la tierra que se sembraba con una fanega
          de grano, unos 55,5 litros. En un suelo bueno el grano se echa más espeso que en uno
          pobre, así que la misma fanega de trigo cubría más o menos tierra según la zona y el
          cultivo.</dd>

        <dt>¿Cuánto es una fanegada en Colombia?</dt>
        <dd>Una fanegada colombiana son 6.400 metros cuadrados: un cuadrado de 80 × 80 metros, 0,64
          hectáreas. Una hectárea son 1,5625 fanegadas.</dd>

        <dt>¿Cuánto es un celemín de tierra?</dt>
        <dd>Un celemín es la doceava parte de una fanega: con la de marco real, unos 537 metros
          cuadrados. Cada celemín se divide en cuatro cuartillos de unos 134 m².</dd>
      </dl>
      <p>
        ¿Tienes una finca en fanegas? Pásala a metros cuadrados con la tabla de tu provincia,
        conviértela con el <a href="${conv}">conversor de superficies</a> y escribe las hectáreas
        en el <a href="/">Hectareómetro</a> para verla dibujada sobre el mapa. O
        <a href="/medir-superficie/">mide la finca</a> dibujando sus lindes. La historia completa
        —la hectárea, el acre, la fanega y por qué casi todas miden trabajo— está en
        <a href="${hub}">las unidades de superficie</a>.
      </p>`;
  return {
    key: 'cuanto-es-una-fanega', lang: 'es', ha: 0.644,
    family: 'hectareas', published: '2026-11-03', modified: '2026-11-03',
    slug: 'cuanto-es-una-fanega',
    path: FANEGA_PATH,
    presetExtra: ' var PRESET_ZOOM = 18; var PRESET_LAT = 40.96503; var PRESET_LON = -5.66405;',
    title: 'Una fanega de tierra son 6.440 m² (0,64 ha) en Castilla: tabla por provincias | Hectareómetro',
    description: 'Una fanega de tierra de marco real son 6.439,56 m², 0,644 hectáreas, pero en Madrid son 3.424 m² y en Valencia 831. Tabla por provincias, fanegas a hectáreas, la fanegada de Colombia y por qué varía tanto.',
    h1: 'Una fanega de tierra son 6.440 m² en Castilla, 3.424 en Madrid y 831 en Valencia',
    intro,
    question: '¿Cuántos metros cuadrados tiene una fanega de tierra?',
    answer: 'La fanega castellana de marco real tiene 6.439,56 metros cuadrados: un cuadrado de 80,25 metros de lado. Pero cambia según la provincia: 3.424 m² en Madrid, 5.945 en Sevilla, 7.006 en Albacete y 831 en Valencia.',
    faqs: [
      { q: '¿Cuántos metros cuadrados tiene una fanega de tierra?', a: 'La fanega castellana de marco real tiene 6.439,56 metros cuadrados: un cuadrado de 80,25 metros de lado. Pero cambia según la provincia: 3.424 m² en Madrid, 5.945 en Sevilla, 7.006 en Albacete y 831 en Valencia.' },
      { q: '¿Cuántas fanegas tiene una hectárea?', a: 'Una hectárea son 1,55 fanegas de marco real, y una fanega son 0,644 hectáreas. Con la fanega de Madrid, de 3.424 m², una hectárea son 2,92 fanegas.' },
      { q: '¿Cuánto son 10 fanegas de tierra en hectáreas?', a: 'Con la fanega de marco real, 10 fanegas son 6,44 hectáreas (64.396 m²), unos nueve campos de fútbol. Con la fanega de Madrid serían 3,42 hectáreas y con la hanegada valenciana, 0,83.' },
      { q: '¿Por qué la fanega mide distinto en cada provincia?', a: 'Porque no nació como una superficie, sino como la tierra que se sembraba con una fanega de grano, unos 55,5 litros. En un suelo bueno el grano se echa más espeso que en uno pobre, así que la misma fanega de trigo cubría más o menos tierra según la zona y el cultivo.' },
      { q: '¿Cuánto es una fanegada en Colombia?', a: 'Una fanegada colombiana son 6.400 metros cuadrados: un cuadrado de 80 × 80 metros, 0,64 hectáreas. Una hectárea son 1,5625 fanegadas.' },
      { q: '¿Cuánto es un celemín de tierra?', a: 'Un celemín es la doceava parte de una fanega: con la de marco real, unos 537 metros cuadrados. Cada celemín se divide en cuatro cuartillos de unos 134 m².' },
    ],
    linkLabel: '¿Cuánto es una fanega?',
  };
}

// ¿Cuánto mide el mapa de GTA 6? Out-of-calendar article (asked by David on
// 2026-11-23, four days after the release), bilingual: the topic is universal.
// Preset: a 15.000 ha circle (150 km², 6,9 km of radius) over the Puerta del
// Sol (downtown Miami in English, since Vice City is Miami).
// IMPORTANT: Rockstar has published NO area. Every km² below is an estimate,
// and the copy says so. Review when somebody measures the shipped map.
// Data validated 2026-11-23 (web):
// - Released 19-nov-2026 for PS5 and Xbox Series X|S.
//   https://www.rockstargames.com/VI/out-now
// - Official statements are ratios only: about twice the map of GTA V, three
//   times the playable area of Red Dead Redemption 2, Vice City twice the size
//   of Los Santos (Rockstar to The New York Times and Edge, relayed by VGC).
//   https://www.videogameschronicle.com/news/grand-theft-auto-6s-map-is-three-times-bigger-than-red-dead-redemption-2/
// - ~150 km² with the sea = 2 × the 75,84 km² usually given for GTA V
//   (arithmetic on Rockstar's ratio, not a measurement).
//   https://www.notebookcheck.net/GTA-6-Vice-City-map-size-and-completion-time-revealed.1381025.0.html
// - ~85 km² of land: community map v16, sept-2026 (85,6 km²; other community
//   measurements give 83-84). Vice City built-up area: 13-17 km² (community).
//   All pre-release. https://www.notebookcheck.net/GTA-6-New-map-shows-Leonida-in-unprecedented-detail-and-smaller-than-expected.1404443.0.html
//   https://www.tweaktown.com/news/113726/a-new-fan-video-shows-gta-6s-vice-city-is-nearly-twice-the-size-of-gta-5s-los-santos/index.html
// - Crossing times on the released game (Zack Zwiezen, Kotaku, 18-nov-2026):
//   walking 3 h 21 min, running 1 h 41 min, driving 10 min 53 s, prop plane
//   5 min 51 s; GTA V: about 2,5 h walking and about 8 min driving.
//   https://kotaku.com/it-took-me-over-three-hours-to-walk-across-gta-6s-massive-map-2000755572
// - Earlier maps (community measurements): GTA V 75,8 km² (about 49 of land),
//   RDR2 ~75, San Andreas 38,2, GTA IV 16,1, Vice City (2002) 9,1, GTA III 8,1.
//   https://www.thegamer.com/which-grand-theft-auto-has-the-biggest-world-map/
// - Real places: City of Miami 36,00 sq mi = 93,2 km² and Miami Beach 7,69
//   sq mi = 19,9 km² of land (US Census QuickFacts 2020); Manhattan 59,1 km²,
//   Barcelona 101,4 km², Madrid 604,5 km², Paris 105,4 km² (as in LADDER_REFS).
const GTA6_ALTERNATES = {
  es: '/cuanto-mide-el-mapa-de-gta-6/',
  en: '/en/how-big-is-the-gta-6-map/',
};
const GTA6 = { totalHa: 15000, landHa: 8500, cityHa: 1500 };

function gta6MapArticle(lang) {
  const g = GTA6;
  const ROCKSTAR_URL = 'https://www.rockstargames.com/VI/out-now';
  const KOTAKU_URL = 'https://kotaku.com/it-took-me-over-three-hours-to-walk-across-gta-6s-massive-map-2000755572';
  const VGC_URL = 'https://www.videogameschronicle.com/news/grand-theft-auto-6s-map-is-three-times-bigger-than-red-dead-redemption-2/';
  const MAP_V16_URL = 'https://www.notebookcheck.net/GTA-6-New-map-shows-Leonida-in-unprecedented-detail-and-smaller-than-expected.1404443.0.html';
  if (lang === 'es') {
  const at = (ha, lat, lon, z) => `/?ha=${ha}&lat=${lat}&lon=${lon}&z=${z}`;
  const sol = [40.4169, -3.7033];
  const intro = `      <p>
        <b>El mapa de GTA 6 mide unos 150 kilómetros cuadrados</b> contando el mar, y unos
        <b>85 km² de tierra firme</b>. Es aproximadamente el doble que el de GTA V. Pero hay que
        decirlo desde el principio: <b>Rockstar no ha publicado ninguna cifra oficial</b>. Lo
        único que ha dicho el estudio son proporciones, y todos los kilómetros cuadrados que
        circulan salen de ahí o de mapas medidos por la comunidad.
      </p>
      <p>
        El círculo del mapa de arriba tiene esos <b>150 km²</b>, 15.000 hectáreas, centrado en la
        Puerta del Sol de Madrid: por el norte llega hasta Chamartín. Arrástralo hasta tu
        ciudad, o míralo directamente sobre
        <a href="${at(g.totalHa, 41.3874, 2.1686, 11)}">Barcelona</a>,
        <a href="${at(g.totalHa, 19.4326, -99.1332, 11)}">Ciudad de México</a>,
        <a href="${at(g.totalHa, -34.6037, -58.3816, 11)}">Buenos Aires</a>,
        <a href="${at(g.totalHa, 4.5981, -74.0760, 11)}">Bogotá</a> o sobre
        <a href="${at(g.totalHa, 25.7743, -80.1937, 11)}">la Miami real</a>, que es la ciudad en
        la que se inspira Vice City. Grand Theft Auto VI salió el
        <a href="${ROCKSTAR_URL}" rel="noopener">19 de noviembre de 2026</a> para PlayStation 5 y
        Xbox Series X|S.
      </p>

      <h2>Las tres cifras del mapa de GTA 6</h2>
      <p>
        Cuando alguien dice «el mapa de GTA 6 mide tanto» puede estar hablando de tres cosas
        distintas, y conviene no mezclarlas:
      </p>
      <table class="equiv-table">
        <thead><tr><th>Qué se mide</th><th>Superficie estimada</th><th>De dónde sale</th></tr></thead>
        <tbody>
          <tr><td><a href="${at(g.totalHa, sol[0], sol[1], 11)}">Todo el mapa, con el mar</a></td><td>~150 km² (15.000 ha)</td><td>El doble que GTA V, la proporción que da Rockstar</td></tr>
          <tr><td><a href="${at(g.landHa, sol[0], sol[1], 11)}">Solo la tierra firme de Leonida</a></td><td>~85 km² (8.500 ha)</td><td>Mapas reconstruidos por la comunidad antes del lanzamiento</td></tr>
          <tr><td><a href="${at(g.cityHa, sol[0], sol[1], 12)}">Solo la ciudad de Vice City</a></td><td>13-17 km² (~1.500 ha)</td><td>Mediciones de la comunidad sobre esos mismos mapas</td></tr>
        </tbody>
      </table>
      <p>
        Es decir: los 150 km² que se repiten por todas partes son el mapa <b>entero</b>, con sus
        cayos, sus pantanos y mucho océano. La ciudad de Vice City es unas diez veces más
        pequeña. Y ninguna de las tres cifras se ha medido todavía sobre el juego ya publicado:
        son estimaciones anteriores al 19 de noviembre, y las actualizaremos cuando alguien lo
        haga.
      </p>

      <h2>Qué ha dicho Rockstar exactamente</h2>
      <p>
        Rockstar solo ha dado comparaciones con sus juegos anteriores, a medios como The New
        York Times y la revista Edge: que el mapa es <b>aproximadamente el doble</b> que el de
        GTA V, que tiene unas <b>tres veces el área jugable</b> de Red Dead Redemption 2 y que
        <b>Vice City dobla a Los Santos</b>
        (<a href="${VGC_URL}" rel="noopener">lo recoge VGC</a>). Como el mapa de GTA V se suele
        cifrar en unos 76 km² con su mar, el doble da los famosos 150.
      </p>
      <p>
        La cifra de tierra firme viene de otro sitio: de la comunidad que lleva años
        reconstruyendo el mapa a partir de tráilers y capturas. Su
        <a href="${MAP_V16_URL}" rel="noopener">versión de septiembre de 2026</a> daba 85,6 km²
        de tierra, bastante menos que los 125 que se manejaban en 2024.
      </p>

      <h2>150 km² en cosas que conoces</h2>
      <ul class="examples-list">
        <li><b>Una vez y media Barcelona</b> (el municipio mide 101 km²).</li>
        <li><b>Una cuarta parte de Madrid</b> (el municipio mide 605 km²).</li>
        <li><b>Dos veces y media Manhattan</b> (59 km²).</li>
        <li>Casi todo <b>Liechtenstein</b> (160 km²).</li>
        <li>Unos <b>21.000 campos de fútbol</b>, o
          <a href="/15000-hectareas/">15.000 hectáreas</a>: un círculo de 6,9 km de radio o un
          cuadrado de 12,2 km de lado.</li>
      </ul>
      <p>
        Y aquí está la comparación más curiosa. La <b>ciudad de Miami real</b> tiene 93 km² de
        tierra: toda la tierra firme de Leonida, con sus seis regiones, cabe en
        <a href="${at(g.landHa, 25.7743, -80.1937, 11)}">algo menos que la Miami de verdad</a>.
        Y Vice City, con sus 13 a 17 km², es más pequeña que Miami Beach (20 km²) y equivale a
        una sexta parte de la ciudad en la que se inspira. Los mundos abiertos no son grandes
        por superficie, sino por densidad: en esos kilómetros hay que meter una ciudad, unos
        cayos, unos pantanos y una montaña.
      </p>

      <h2>GTA 6 frente a los mapas anteriores</h2>
      <p>
        Ninguna de estas cifras es oficial: son las mediciones de la comunidad que se citan
        habitualmente, con el mar incluido.
      </p>
      <table class="equiv-table">
        <thead><tr><th>Juego</th><th>Mapa</th><th>En el mundo real</th></tr></thead>
        <tbody>
          <tr><td>GTA VI (2026)</td><td>~150 km²</td><td><a href="/15000-hectareas/">15.000 hectáreas</a>: una vez y media Barcelona</td></tr>
          <tr><td>GTA V (2013)</td><td>~76 km²</td><td>Tres cuartas partes de Barcelona</td></tr>
          <tr><td>Red Dead Redemption 2 (2018)</td><td>~75 km²</td><td>Algo más que Manhattan</td></tr>
          <tr><td>GTA San Andreas (2004)</td><td>~38 km²</td><td><a href="/4000-hectareas/">Unas 4.000 hectáreas</a></td></tr>
          <tr><td>GTA IV (2008)</td><td>~16 km²</td><td>Como la Vice City de GTA 6</td></tr>
          <tr><td>GTA Vice City (2002)</td><td>~9 km²</td><td><a href="/1000-hectareas/">Menos de 1.000 hectáreas</a></td></tr>
        </tbody>
      </table>
      <p>
        El dato que mejor resume el salto: <b>solo la ciudad</b> de Vice City de 2026 ya es más
        grande que <b>todo el mapa</b> del Vice City de 2002, y el mapa completo es unas
        dieciséis veces mayor.
      </p>

      <h2>Cuánto se tarda en cruzarlo</h2>
      <p>
        Esto sí está medido sobre el juego publicado.
        <a href="${KOTAKU_URL}" rel="noopener">Zack Zwiezen, de Kotaku</a>, cruzó Leonida de sur
        a norte de cuatro maneras:
      </p>
      <ul class="examples-list">
        <li><b>Andando:</b> 3 horas y 21 minutos (en GTA V, unas dos horas y media).</li>
        <li><b>Corriendo:</b> 1 hora y 41 minutos.</li>
        <li><b>En coche</b>, por autopista: 10 minutos y 53 segundos (en GTA V, unos ocho).</li>
        <li><b>En avioneta:</b> 5 minutos y 51 segundos.</li>
      </ul>

      <h2>Leonida: una Florida en miniatura</h2>
      <p>
        El estado de Leonida es la Florida de Rockstar, y sus seis regiones tienen modelo real:
        <b>Vice City</b> es Miami, los <b>Leonida Keys</b> son los cayos de Florida,
        <b>Grassrivers</b> son los Everglades, y a ellas se suman Port Gellhorn, Ambrosia y el
        parque nacional de Mount Kalaga. La escala, eso sí, es de maqueta: solo el parque
        nacional de los Everglades de verdad mide unos 6.200 km², cuarenta veces el mapa entero
        del juego.
      </p>

      <h2>Preguntas frecuentes sobre el mapa de GTA 6</h2>
      <dl class="faq">
        <dt>¿Cuánto mide el mapa de GTA 6?</dt>
        <dd>Rockstar no ha publicado una cifra oficial. Las estimaciones son de unos
          <a href="/15000-hectareas/">150 km²</a> contando el mar, que es el doble que GTA V, y
          de unos 85 km² de tierra firme según los mapas reconstruidos por la comunidad.</dd>

        <dt>¿Cuánto mide Vice City en GTA 6?</dt>
        <dd>La zona urbana de Vice City mide entre 13 y 17 km² según las mediciones de la
          comunidad. Rockstar solo ha dicho que es el doble de grande que Los Santos. Los 150 km²
          que se citan a menudo son el mapa entero, no la ciudad.</dd>

        <dt>¿Es más grande el mapa de GTA 6 que el de GTA 5?</dt>
        <dd>Sí, aproximadamente el doble. El mapa de GTA V se suele cifrar en unos 76 km² con el
          mar y el de GTA 6 en unos 150 km². En tierra firme la diferencia es algo menor: unos 85
          km² frente a unos 49.</dd>

        <dt>¿A qué equivale el mapa de GTA 6 en el mundo real?</dt>
        <dd>Sus 150 km² son una vez y media el municipio de Barcelona, una cuarta parte del de
          Madrid o dos veces y media Manhattan. Su tierra firme, unos 85 km², es algo menos que la
          ciudad de Miami real, que tiene 93 km².</dd>

        <dt>¿Cuánto se tarda en cruzar el mapa de GTA 6?</dt>
        <dd>Según las pruebas de Kotaku sobre el juego ya publicado, de sur a norte se tarda 3
          horas y 21 minutos andando, 1 hora y 41 minutos corriendo, casi 11 minutos en coche y
          menos de 6 minutos en avioneta.</dd>

        <dt>¿En qué lugar real se basa el mapa de GTA 6?</dt>
        <dd>En Florida. El estado de Leonida es una versión reducida de Florida: Vice City es
          Miami, los Leonida Keys son los cayos y Grassrivers son los Everglades.</dd>
      </dl>
      <p>
        ¿Quieres comparar otro mapa? Escribe sus hectáreas en el <a href="/">Hectareómetro</a>
        (1 km² son 100 hectáreas) y se dibuja a escala sobre tu ciudad, o usa el
        <a href="/hectareas-a-metros-cuadrados/?a=150&u=km2">conversor de superficies</a> para
        pasar los kilómetros cuadrados a lo que necesites. Cifras revisadas el 23 de noviembre
        de 2026.
      </p>`;
  return {
    key: 'mapa-gta-6', lang: 'es', ha: g.totalHa,
    family: 'hectareas', published: '2026-11-23', modified: '2026-11-23',
    slug: 'cuanto-mide-el-mapa-de-gta-6',
    path: GTA6_ALTERNATES.es, alternates: GTA6_ALTERNATES,
    presetExtra: ` var PRESET_ZOOM = 11; var PRESET_LAT = ${sol[0]}; var PRESET_LON = ${sol[1]};`,
    title: 'Tamaño del mapa de GTA 6: unos 150 km² (85 de tierra), dibujado sobre tu ciudad | Hectareómetro',
    description: 'El mapa de GTA 6 mide unos 150 km² con el mar y unos 85 de tierra firme, el doble que GTA V. Vice City, entre 13 y 17 km². No hay cifra oficial de Rockstar: míralo a escala sobre Madrid, Barcelona o Miami.',
    h1: 'El mapa de GTA 6 mide unos 150 km²: así de grande es en el mundo real',
    intro,
    question: '¿Cuánto mide el mapa de GTA 6?',
    answer: 'Rockstar no ha publicado una cifra oficial. Las estimaciones son de unos 150 km² contando el mar, que es el doble que GTA V, y de unos 85 km² de tierra firme según los mapas reconstruidos por la comunidad.',
    faqs: [
      { q: '¿Cuánto mide el mapa de GTA 6?', a: 'Rockstar no ha publicado una cifra oficial. Las estimaciones son de unos 150 km² contando el mar, que es el doble que GTA V, y de unos 85 km² de tierra firme según los mapas reconstruidos por la comunidad.' },
      { q: '¿Cuánto mide Vice City en GTA 6?', a: 'La zona urbana de Vice City mide entre 13 y 17 km² según las mediciones de la comunidad. Rockstar solo ha dicho que es el doble de grande que Los Santos. Los 150 km² que se citan a menudo son el mapa entero, no la ciudad.' },
      { q: '¿Es más grande el mapa de GTA 6 que el de GTA 5?', a: 'Sí, aproximadamente el doble. El mapa de GTA V se suele cifrar en unos 76 km² con el mar y el de GTA 6 en unos 150 km². En tierra firme la diferencia es algo menor: unos 85 km² frente a unos 49.' },
      { q: '¿A qué equivale el mapa de GTA 6 en el mundo real?', a: 'Sus 150 km² son una vez y media el municipio de Barcelona, una cuarta parte del de Madrid o dos veces y media Manhattan. Su tierra firme, unos 85 km², es algo menos que la ciudad de Miami real, que tiene 93 km².' },
      { q: '¿Cuánto se tarda en cruzar el mapa de GTA 6?', a: 'Según las pruebas de Kotaku sobre el juego ya publicado, de sur a norte se tarda 3 horas y 21 minutos andando, 1 hora y 41 minutos corriendo, casi 11 minutos en coche y menos de 6 minutos en avioneta.' },
      { q: '¿En qué lugar real se basa el mapa de GTA 6?', a: 'En Florida. El estado de Leonida es una versión reducida de Florida: Vice City es Miami, los Leonida Keys son los cayos y Grassrivers son los Everglades.' },
    ],
    linkLabel: '¿Cuánto mide el mapa de GTA 6?',
  };
  }

  // English mirror: the circle sits over downtown Miami, the real Vice City.
  const at = (ha, lat, lon, z) => `/en/?ha=${ha}&lat=${lat}&lon=${lon}&z=${z}`;
  const miami = [25.7743, -80.1937];
  const intro = `      <p>
        <b>The GTA 6 map is about 150 square kilometres</b> (58 square miles) including the sea,
        and about <b>85 km² (33 sq mi) of land</b>. That is roughly twice the size of GTA V. One
        thing needs saying up front, though: <b>Rockstar has not published an official
        figure</b>. All the studio has given are ratios, and every square kilometre you see
        quoted comes from those or from maps measured by the community.
      </p>
      <p>
        The circle on the map above is those <b>150 km²</b>, or 15,000 hectares, centred on
        downtown Miami, the real city behind Vice City. Drag it to your own city, or jump
        straight to it over
        <a href="${at(g.totalHa, 40.7580, -73.9855, 11)}">New York</a>,
        <a href="${at(g.totalHa, 34.0522, -118.2437, 11)}">Los Angeles</a>,
        <a href="${at(g.totalHa, 51.5074, -0.1278, 10)}">London</a> or
        <a href="${at(g.totalHa, -33.8688, 151.2093, 11)}">Sydney</a>. Grand Theft Auto VI
        came out on <a href="${ROCKSTAR_URL}" rel="noopener">19 November 2026</a> for PlayStation
        5 and Xbox Series X|S.
      </p>

      <h2>The three sizes of the GTA 6 map</h2>
      <p>
        When someone says "the GTA 6 map is this big" they may mean three different things, and
        it pays to keep them apart:
      </p>
      <table class="equiv-table">
        <thead><tr><th>What is measured</th><th>Estimated area</th><th>Where it comes from</th></tr></thead>
        <tbody>
          <tr><td><a href="${at(g.totalHa, miami[0], miami[1], 11)}">The whole map, sea included</a></td><td>~150 km² (58 sq mi)</td><td>Twice GTA V, the ratio Rockstar gives</td></tr>
          <tr><td><a href="${at(g.landHa, miami[0], miami[1], 11)}">The land of Leonida only</a></td><td>~85 km² (33 sq mi)</td><td>Community maps rebuilt before launch</td></tr>
          <tr><td><a href="${at(g.cityHa, miami[0], miami[1], 12)}">Vice City alone</a></td><td>13–17 km² (5–6.5 sq mi)</td><td>Community measurements on those same maps</td></tr>
        </tbody>
      </table>
      <p>
        In other words, the 150 km² quoted everywhere is the <b>whole</b> map, with its keys,
        its swamps and a lot of ocean. Vice City itself is about ten times smaller. And none of
        the three has yet been measured on the released game: they are estimates from before 19
        November, and we will update them when somebody does.
      </p>

      <h2>What Rockstar has actually said</h2>
      <p>
        Rockstar has only compared the map with its earlier games, in interviews with The New
        York Times and Edge magazine: the map is <b>roughly twice</b> the size of GTA V's, it has
        about <b>three times the playable area</b> of Red Dead Redemption 2, and <b>Vice City is
        twice the size of Los Santos</b> (<a href="${VGC_URL}" rel="noopener">as reported by
        VGC</a>). GTA V's map is usually put at about 76 km² with its sea, so doubling it gives
        the famous 150.
      </p>
      <p>
        The land figure comes from somewhere else: the community that has spent years rebuilding
        the map from trailers and screenshots. Its
        <a href="${MAP_V16_URL}" rel="noopener">September 2026 version</a> put the land at 85.6
        km², well below the 125 km² that was being quoted in 2024.
      </p>

      <h2>150 km² in things you know</h2>
      <ul class="examples-list">
        <li><b>Two and a half Manhattans</b> (59 km²).</li>
        <li><b>1.6 times the real City of Miami</b> (93 km² of land).</li>
        <li><b>Paris and almost half as much again</b> (the city proper is 105 km²).</li>
        <li>Almost the whole of <b>Liechtenstein</b> (160 km²).</li>
        <li>About <b>21,000 football pitches</b>, or
          <a href="/en/15000-hectares/">15,000 hectares</a>: a circle with a 6.9 km (4.3 mile)
          radius, or a square 12.2 km on each side.</li>
      </ul>
      <p>
        Here is the comparison worth remembering. The <b>real City of Miami</b> has 93 km² of
        land: all the land in Leonida, six regions and all, fits in
        <a href="${at(g.landHa, miami[0], miami[1], 11)}">slightly less than the real Miami</a>.
        And Vice City, at 13 to 17 km², is smaller than Miami Beach (20 km²) and about a sixth
        of the city it is modelled on. Open worlds are not big in area; they are dense. Those
        few square kilometres have to hold a city, a chain of keys, a swamp and a mountain.
      </p>

      <h2>GTA 6 against the earlier maps</h2>
      <p>
        None of these figures is official: they are the community measurements usually quoted,
        sea included.
      </p>
      <table class="equiv-table">
        <thead><tr><th>Game</th><th>Map</th><th>In the real world</th></tr></thead>
        <tbody>
          <tr><td>GTA VI (2026)</td><td>~150 km²</td><td><a href="/en/15000-hectares/">15,000 hectares</a>: two and a half Manhattans</td></tr>
          <tr><td>GTA V (2013)</td><td>~76 km²</td><td>A little more than Manhattan</td></tr>
          <tr><td>Red Dead Redemption 2 (2018)</td><td>~75 km²</td><td>A little more than Manhattan</td></tr>
          <tr><td>GTA San Andreas (2004)</td><td>~38 km²</td><td><a href="/en/4000-hectares/">About 4,000 hectares</a></td></tr>
          <tr><td>GTA IV (2008)</td><td>~16 km²</td><td>About the Vice City of GTA 6</td></tr>
          <tr><td>GTA Vice City (2002)</td><td>~9 km²</td><td><a href="/en/1000-hectares/">Under 1,000 hectares</a></td></tr>
        </tbody>
      </table>
      <p>
        The line that sums up the jump: the <b>city alone</b> in 2026's Vice City is already
        bigger than the <b>entire map</b> of 2002's Vice City, and the full map is about sixteen
        times larger.
      </p>

      <h2>How long it takes to cross</h2>
      <p>
        This part has been measured on the released game.
        <a href="${KOTAKU_URL}" rel="noopener">Zack Zwiezen at Kotaku</a> crossed Leonida from
        south to north four ways:
      </p>
      <ul class="examples-list">
        <li><b>Walking:</b> 3 hours 21 minutes (GTA V: about two and a half hours).</li>
        <li><b>Running:</b> 1 hour 41 minutes.</li>
        <li><b>Driving</b>, mostly on highways: 10 minutes 53 seconds (GTA V: about eight).</li>
        <li><b>In a prop plane:</b> 5 minutes 51 seconds.</li>
      </ul>

      <h2>Leonida: Florida in miniature</h2>
      <p>
        The state of Leonida is Rockstar's Florida, and its six regions have real models:
        <b>Vice City</b> is Miami, the <b>Leonida Keys</b> are the Florida Keys and
        <b>Grassrivers</b> is the Everglades, joined by Port Gellhorn, Ambrosia and Mount Kalaga
        National Park. The scale is a model's, though: the real Everglades National Park alone
        is about 6,200 km² (2,400 sq mi), forty times the game's entire map.
      </p>

      <h2>Frequently asked questions about the GTA 6 map</h2>
      <dl class="faq">
        <dt>How big is the GTA 6 map?</dt>
        <dd>Rockstar has not published an official figure. Estimates put it at about
          <a href="/en/15000-hectares/">150 km²</a> (58 square miles) including the sea, which
          is twice GTA V, and about 85 km² (33 square miles) of land according to
          community-built maps.</dd>

        <dt>How big is Vice City in GTA 6?</dt>
        <dd>The built-up area of Vice City is between 13 and 17 km² (5 to 6.5 square miles)
          according to community measurements. Rockstar has only said it is twice the size of
          Los Santos. The 150 km² often quoted is the whole map, not the city.</dd>

        <dt>Is the GTA 6 map bigger than GTA 5?</dt>
        <dd>Yes, roughly twice as big. GTA V's map is usually put at about 76 km² with the sea
          and GTA 6's at about 150 km². On land the gap is a little smaller: about 85 km² against
          about 49.</dd>

        <dt>What is the GTA 6 map equal to in the real world?</dt>
        <dd>Its 150 km² is two and a half times Manhattan, 1.6 times the City of Miami or
          almost the whole of Liechtenstein. Its land, about 85 km², is slightly less than the
          real City of Miami, which has 93 km².</dd>

        <dt>How long does it take to cross the GTA 6 map?</dt>
        <dd>In Kotaku's tests on the released game, south to north takes 3 hours 21 minutes on
          foot, 1 hour 41 minutes running, almost 11 minutes by car and under 6 minutes in a
          prop plane.</dd>

        <dt>What real place is the GTA 6 map based on?</dt>
        <dd>Florida. The state of Leonida is a scaled-down Florida: Vice City is Miami, the
          Leonida Keys are the Florida Keys and Grassrivers is the Everglades.</dd>
      </dl>
      <p>
        Want to compare another map? Type its hectares into the
        <a href="/en/">Hectareometer</a> (1 km² is 100 hectares) and it is drawn to scale over
        your city, or use the
        <a href="/en/hectares-to-square-meters/?a=150&u=km2">area converter</a> to turn square
        kilometres into square miles or acres. Figures checked on 23 November 2026.
      </p>`;
  return {
    key: 'mapa-gta-6', lang: 'en', ha: g.totalHa,
    family: 'hectareas', published: '2026-11-23', modified: '2026-11-23',
    slug: 'how-big-is-the-gta-6-map',
    path: GTA6_ALTERNATES.en, alternates: GTA6_ALTERNATES,
    presetExtra: ` var PRESET_ZOOM = 11; var PRESET_LAT = ${miami[0]}; var PRESET_LON = ${miami[1]};`,
    title: 'GTA 6 map size: about 150 km² (58 sq mi), drawn to scale over real Miami | Hectareometer',
    description: 'The GTA 6 map is about 150 km² (58 sq mi) with the sea and about 85 km² of land, twice GTA V. Vice City is 13 to 17 km². There is no official Rockstar figure: see it to scale over Miami, New York or London.',
    h1: 'The GTA 6 map is about 150 km²: this is how big that really is',
    intro,
    question: 'How big is the GTA 6 map?',
    answer: 'Rockstar has not published an official figure. Estimates put it at about 150 km² (58 square miles) including the sea, which is twice GTA V, and about 85 km² (33 square miles) of land according to community-built maps.',
    faqs: [
      { q: 'How big is the GTA 6 map?', a: 'Rockstar has not published an official figure. Estimates put it at about 150 km² (58 square miles) including the sea, which is twice GTA V, and about 85 km² (33 square miles) of land according to community-built maps.' },
      { q: 'How big is Vice City in GTA 6?', a: 'The built-up area of Vice City is between 13 and 17 km² (5 to 6.5 square miles) according to community measurements. Rockstar has only said it is twice the size of Los Santos. The 150 km² often quoted is the whole map, not the city.' },
      { q: 'Is the GTA 6 map bigger than GTA 5?', a: 'Yes, roughly twice as big. GTA V\'s map is usually put at about 76 km² with the sea and GTA 6\'s at about 150 km². On land the gap is a little smaller: about 85 km² against about 49.' },
      { q: 'What is the GTA 6 map equal to in the real world?', a: 'Its 150 km² is two and a half times Manhattan, 1.6 times the City of Miami or almost the whole of Liechtenstein. Its land, about 85 km², is slightly less than the real City of Miami, which has 93 km².' },
      { q: 'How long does it take to cross the GTA 6 map?', a: 'In Kotaku\'s tests on the released game, south to north takes 3 hours 21 minutes on foot, 1 hour 41 minutes running, almost 11 minutes by car and under 6 minutes in a prop plane.' },
      { q: 'What real place is the GTA 6 map based on?', a: 'Florida. The state of Leonida is a scaled-down Florida: Vice City is Miami, the Leonida Keys are the Florida Keys and Grassrivers is the Everglades.' },
    ],
    linkLabel: 'How big is the GTA 6 map?',
  };
}

// El origen de la hectárea. Bilingual spoke of /unidades-de-superficie/ (series
// «El origen de las unidades», slot 2026-11-13), the contrast piece of the
// acre and the fanega: those measure work, this one was born from a law.
// Preset: a one-hectare circle (56,4 m of radius) over an athletics track,
// because a standard 400 m track encloses almost exactly one hectare: two
// straights of 84,39 m and bends of 36,50 m of radius give 10.346 m² (computed
// from the World Athletics marking plan; no source states the area). Estadio
// de Vallehermoso in Spanish, Crystal Palace athletics stadium in English.
// Data validated 2026-12-02 (web, primary texts where possible):
// - Decree of 1-aug-1793, table «Mesures de superficie»: ARE = «carré dont le
//   côté est de 100 mètres» (10.000 m²), déciare 1.000 m², centiare = a 10 m
//   square. Law of 18 germinal an III (7-apr-1795), art. 5: «Are, la mesure de
//   superficie, pour les terrains, égale à un carré de dix mètres de côté»;
//   art. 6-7 give the prefixes déca, hecto, kilo, myria and say the other
//   names are composed the same way: the word «hectare» is NOT in the law.
//   Art. 22 suspends decimal time indefinitely.
//   https://mjp.univ-perp.fr/france/1793mesures.htm
// - «Hectare» first attested 25-jul-1795 (La Feuille du cultivateur), from
//   hect(o)- + are; are from Latin area. https://www.cnrtl.fr/etymologie/hectare
// - Arrêté of 13 brumaire an IX (4-nov-1800): optional French names, hectare =
//   arpent, are = perche carrée. Old arpents: Paris 3.419 m², commun 4.221 m²,
//   eaux et forêts 5.107 m². https://fr.wikipedia.org/wiki/Arpent
//   Law of 4-jul-1837: metric units only from 1-jan-1840.
//   https://www.legifrance.gouv.fr/loda/id/LEGITEXT000006060426
// - Spain: Ley of 19-jul-1849 («La hectárea ó cien áreas, igual á diez mil
//   metros cuadrados»), own deadline 1-jan-1860, postponed several times;
//   Real Decreto of 14-feb-1879: compulsory from 1-jul-1880, «improrogables».
//   https://boe.es/gazeta/dias/1849/07/22/pdfs/GMD-1849-5426.pdf
//   https://boe.es/gazeta/dias/1879/02/16/pdfs/GMD-1879-47.pdf
// - SI: the CIPM adopted are, hectare and their symbols in 1879; the SI
//   Brochure listed the hectare as a non-SI unit «accepted for use with the
//   SI» until the update of 4-jun-2026 (9th ed., v4.01), whose Table 8 is just
//   «Non-SI units» and files it under «historical names for decimal multiples
//   and submultiples of SI units»: 1 ha = 1 hm² = 10⁴ m².
//   https://www.bipm.org/en/-/2026-06-04-updated-si-brochure-clarifies-the-status-of-non-si-units
//   Spain: Real Decreto 2032/2009, table 6, still lists it as accepted and
//   authorised (https://www.boe.es/buscar/act.php?id=BOE-A-2010-927). EU:
//   Directive 80/181/EEC allows the are for «area of farmland and building
//   land» and adds that its multiple of 10² «is called a hectare».
//   https://www.legislation.gov.uk/eudr/1980/181/annex
// - UK: hectare the primary land unit from 1-oct-1995; Australia's property
//   industry converted in 1987. https://en.wikipedia.org/wiki/Metrication_in_the_United_Kingdom
//   https://en.wikipedia.org/wiki/Metrication_in_Australia
// - Decare (1.000 m²) in use as stremma (Greece), dönüm (Turkey), mål (Norway)
//   and in Bulgaria. https://en.wikipedia.org/wiki/Hectare
const HECTARE_ALTERNATES = {
  es: '/origen-de-la-hectarea/',
  en: '/en/origin-of-the-hectare/',
};

function hectareOriginArticle(lang) {
  if (lang === 'es') {
  const conv = '/hectareas-a-metros-cuadrados/';
  const hub = '/unidades-de-superficie/';
  const track = 'lat=40.4416&lon=-3.70991&z=18';
  const intro = `      <p>
        <b>Una hectárea son 10.000 metros cuadrados</b>: un cuadrado de 100 × 100 metros, cien
        áreas, la centésima parte de un kilómetro cuadrado. Y a diferencia de casi todas las
        medidas de tierra que hubo antes, no salió del campo sino de un despacho: la inventó la
        Francia revolucionaria, por ley, entre 1793 y 1795. Lo curioso es que la inventó
        <b>dos veces</b>, con dos nombres distintos, y que la ley que la creó no llega a escribir
        la palabra «hectárea».
      </p>
      <p>
        El círculo del mapa es <b><a href="/?ha=1&${track}">una hectárea</a></b> sobre el estadio
        de Vallehermoso, en Madrid. No es casualidad: una pista de atletismo de 400 metros
        encierra casi exactamente una hectárea (1,03). Arrástralo hasta un sitio que conozcas.
        Este artículo forma parte de <a href="${hub}">las unidades de superficie y de dónde
        vienen</a>, junto a <a href="/cuanto-es-un-acre/">el acre</a> y
        <a href="/cuanto-es-una-fanega/">la fanega</a>, que miden trabajo. Si solo quieres el
        número, el <a href="${conv}?a=1&u=ha">conversor de superficies</a> lo hace al instante.
      </p>

      <h2>1793: cuando el área medía una hectárea</h2>
      <p>
        El primer intento es de 1793. El decreto del 1 de agosto de ese año, el que puso en marcha
        el sistema métrico provisional, definió la unidad de superficie para la tierra con el
        nombre de <b><i>are</i></b>, del latín <i>area</i>, y le dio el tamaño de un cuadrado de
        <b>cien metros de lado</b>. Es decir: el «área» original eran 10.000 m², lo que hoy
        llamamos hectárea. Sus divisiones eran la <i>déciare</i>, de 1.000 m², y la
        <i>centiare</i>, que era un cuadrado de diez metros de lado.
      </p>
      <p>
        Aquel tamaño no era caprichoso. Un cuadrado de cien metros se parecía a lo que un
        agricultor francés ya manejaba: el <i>arpent</i>, que según su tipo medía de
        <a href="${conv}?a=3419&u=m2">3.419</a> a <a href="${conv}?a=5107&u=m2">5.107 m²</a>. La
        unidad nueva valía por dos o tres de las viejas.
      </p>

      <h2>1795: la ley que encogió el área y no escribió «hectárea»</h2>
      <p>
        Dos años después, la ley del 18 de germinal del año III, el <b>7 de abril de 1795</b>,
        reordenó todo el sistema y cambió de idea. Su artículo 5 define el <i>are</i> como la
        medida de superficie para los terrenos, «igual a un cuadrado de diez metros de lado»:
        <b>100 m²</b>, cien veces menos que en 1793. El nombre se quedó; el tamaño, no.
      </p>
      <p>
        La misma ley creó los prefijos <i>déca</i>, <i>hecto</i>, <i>kilo</i> y <i>myria</i>, y se
        limitó a decir que los nombres de las demás medidas se formarían igual. Así que la
        hectárea no aparece escrita en ella: se deduce. <b>Hecto</b> viene del griego
        <i>hekatón</i>, «cien», y <b>hecto + área</b> da hectárea: cien áreas. La palabra está
        documentada por primera vez tres meses más tarde, en julio de 1795, en un periódico para
        agricultores.
      </p>
      <p>
        Un detalle que retrata la época: esa misma ley de 1795 es la que suspendió
        «indefinidamente» la hora decimal, el día de diez horas de cien minutos. De los inventos
        decimales de la Revolución, el metro, el litro, el gramo y la hectárea sobrevivieron; el
        reloj no.
      </p>

      <h2>Por qué triunfó la hectárea y no el área</h2>
      <p>
        Porque el área de 100 m² se quedó pequeña para el campo. Un campo de fútbol son 71 áreas y
        una finca modesta de cincuenta hectáreas serían 5.000. La unidad útil era justo la que la
        ley no nombraba, la de cien áreas, y es la que acabó dando nombre a todo: nadie dice que
        ha ardido un millón de áreas.
      </p>
      <table class="equiv-table">
        <thead><tr><th>Unidad</th><th>Cuánto es</th><th>Dónde se usa</th></tr></thead>
        <tbody>
          <tr><td>Centiárea</td><td>1 m²</td><td>La última cifra de una escritura</td></tr>
          <tr><td><a href="${conv}?a=100&u=m2">Área</a></td><td>100 m²</td><td>Un cuadrado de 10 × 10 m</td></tr>
          <tr><td><a href="${conv}?a=1000&u=m2">Decárea</a></td><td>1.000 m²</td><td>Es el <i>stremma</i> griego, el <i>dönüm</i> turco y el <i>mål</i> noruego</td></tr>
          <tr><td><a href="/">Hectárea</a></td><td>10.000 m²</td><td>La tierra en casi todo el mundo</td></tr>
          <tr><td><a href="/100-hectareas/">Kilómetro cuadrado</a></td><td>100 hectáreas</td><td>Municipios, países, incendios grandes</td></tr>
        </tbody>
      </table>
      <p>
        Las tres primeras siguen vivas en los papeles. La superficie de una finca se sigue
        expresando en <b>hectáreas, áreas y centiáreas</b>, que es una forma de escribir metros
        cuadrados de dos en dos cifras: 2 hectáreas, 35 áreas y 10 centiáreas son 23.510 m².
      </p>

      <h2>1800: el intento de llamarla «arpent»</h2>
      <p>
        A los franceses los nombres griegos les sonaban raros, y el gobierno cedió. Un decreto del
        4 de noviembre de 1800 permitió usar nombres «franceses» para las medidas nuevas: la
        hectárea podía llamarse <i>arpent</i> y el área, <i>perche carrée</i>. La hectárea pasó
        cuarenta años con dos nombres, hasta que una ley de 1837 hizo obligatorio el sistema
        métrico, con sus nombres propios, desde el 1 de enero de 1840.
      </p>

      <h2>España: legal en 1849, obligatoria en 1880</h2>
      <p>
        España adoptó el sistema métrico con la Ley de Pesas y Medidas del <b>19 de julio de
        1849</b>, que define las tres unidades de tierra: «La hectárea ó cien áreas, igual á diez
        mil metros cuadrados», el área y la centiárea. La ley se daba de plazo hasta 1860 y no lo
        cumplió: después de varias prórrogas, un real decreto de 1879 fijó como fecha definitiva
        el <b>1 de julio de 1880</b>.
      </p>
      <p>
        Tardó porque sustituía a un mundo entero. Cada provincia medía su tierra a su manera, y la
        hectárea venía a jubilar a <a href="/cuanto-es-una-fanega/">la fanega</a>, que iba de 715
        a 7.006 m² según dónde estuviera la finca, a la aranzada, a la yugada, al ferrado y al día
        de bueyes. Una hectárea son 1,55 fanegas de marco real.
      </p>

      <h2>No es del Sistema Internacional, y desde 2026 lo es un poco menos</h2>
      <p>
        La unidad de superficie del Sistema Internacional es el metro cuadrado. La hectárea es una
        invitada antigua: el Comité Internacional de Pesas y Medidas adoptó el área, la hectárea y
        sus símbolos en 1879, y durante décadas el folleto oficial del SI la incluyó entre las
        unidades ajenas al sistema cuyo uso se aceptaba con él.
      </p>
      <p>
        Eso cambió en <b>junio de 2026</b>. La Oficina Internacional de Pesas y Medidas actualizó
        el folleto y retiró esa etiqueta: ahora la hectárea figura en una lista de «unidades no
        SI», como <b>nombre histórico</b> de un múltiplo decimal, el hectómetro cuadrado. No se
        prohíbe ni se desaconseja; simplemente deja de tener un estatus especial.
      </p>
      <p>
        En la práctica no cambia nada. En España sigue siendo una unidad legal por el Real Decreto
        2032/2009, y la directiva europea de unidades de medida autoriza el área para medir tierras
        agrícolas y terrenos edificables y precisa que su múltiplo de cien se llama hectárea. Es
        la unidad de la tierra en toda la Unión Europea.
      </p>

      <h2>Dónde manda la hectárea y dónde el acre</h2>
      <p>
        Hoy la hectárea mide la tierra en casi todo el planeta. El Reino Unido la convirtió en su
        unidad principal el 1 de octubre de 1995, y el sector inmobiliario de Australia se pasó en
        1987. El gran territorio que queda fuera es Estados Unidos, que sigue con
        <a href="/cuanto-es-un-acre/">el acre</a>: una hectárea son 2,47 acres.
      </p>

      <h2>Una hectárea en cosas que conoces</h2>
      <ul class="examples-list">
        <li>Un <b>cuadrado de 100 metros de lado</b>, o un círculo de 56,4 metros de radio.</li>
        <li>Lo que encierra una <b>pista de atletismo</b> de 400 metros: 1,03 hectáreas.</li>
        <li><a href="/hectarea-campo-de-futbol/"><b>1,4 campos de fútbol</b></a>: un campo de 105 ×
          68 metros se queda en 0,71 hectáreas.</li>
        <li>2,47 <a href="/cuanto-es-un-acre/">acres</a> o 1,55
          <a href="/cuanto-es-una-fanega/">fanegas</a> castellanas.</li>
        <li>Y hacia arriba: <a href="/10-hectareas/">10 hectáreas</a>,
          <a href="/100-hectareas/">100 hectáreas</a> (un kilómetro cuadrado) o
          <a href="/1000-hectareas/">1.000 hectáreas</a>, dibujadas sobre el mapa.</li>
      </ul>

      <h2>Preguntas frecuentes sobre la hectárea</h2>
      <dl class="faq">
        <dt>¿Cuántos metros cuadrados tiene una hectárea?</dt>
        <dd>Una hectárea tiene <a href="${conv}?a=1&u=ha">10.000 metros cuadrados</a>: un cuadrado
          de 100 × 100 metros. Son cien áreas, o la centésima parte de un kilómetro cuadrado.</dd>

        <dt>¿Quién inventó la hectárea?</dt>
        <dd>La Francia revolucionaria, al crear el sistema métrico. Un decreto de 1793 definió una
          unidad de tierra de 100 × 100 metros, y la ley del 7 de abril de 1795 fijó el área en 100
          m² y los prefijos de los que sale la hectárea, que son cien áreas.</dd>

        <dt>¿Por qué se llama hectárea?</dt>
        <dd>Porque es un «hecto-área»: cien áreas. Hecto viene del griego hekatón, «cien», y área
          del latín area, «superficie». El área es un cuadrado de 10 × 10 metros, 100 m².</dd>

        <dt>¿Es la hectárea una unidad del Sistema Internacional?</dt>
        <dd>No. La unidad de superficie del Sistema Internacional es el metro cuadrado. La hectárea
          es una unidad ajena al sistema, equivalente a un hectómetro cuadrado, que sigue siendo
          legal en España y en toda la Unión Europea para medir la tierra.</dd>

        <dt>¿Cuánto es un área y cuánto una centiárea?</dt>
        <dd>Un área son <a href="${conv}?a=100&u=m2">100 metros cuadrados</a> y una centiárea, un
          metro cuadrado. Una hectárea tiene 100 áreas y 10.000 centiáreas.</dd>

        <dt>¿Desde cuándo se usa la hectárea en España?</dt>
        <dd>Es legal desde la Ley de Pesas y Medidas del 19 de julio de 1849, pero no fue
          obligatoria de forma general hasta el 1 de julio de 1880, después de varias prórrogas.
          Sustituyó a la <a href="/cuanto-es-una-fanega/">fanega</a> y a las demás medidas
          agrarias de cada provincia.</dd>
      </dl>
      <p>
        ¿Quieres verla? Escribe cualquier número de hectáreas en el <a href="/">Hectareómetro</a>
        y se dibuja a escala sobre tu ciudad, o <a href="/medir-superficie/">mide una
        superficie</a> dibujándola tú. La historia completa, con el acre y la fanega, está en
        <a href="${hub}">las unidades de superficie</a>; y la de la otra gran unidad que salió de
        aquella misma ley, en <a href="/origen-del-metro/">el origen del metro</a>.
      </p>`;
  return {
    key: 'origen-de-la-hectarea', lang: 'es', ha: 1,
    family: 'hectareas', published: '2026-11-13', modified: '2026-11-13',
    slug: 'origen-de-la-hectarea',
    path: HECTARE_ALTERNATES.es, alternates: HECTARE_ALTERNATES,
    presetExtra: ' var PRESET_ZOOM = 18; var PRESET_LAT = 40.4416; var PRESET_LON = -3.70991;',
    title: 'El origen de la hectárea: 10.000 m² inventados por ley en 1795 | Hectareómetro',
    description: 'Una hectárea son 10.000 m², cien áreas. La inventó la Francia revolucionaria dos veces: en 1793 se llamaba «área», y la ley de 1795 que la fijó no escribe la palabra. Cómo llegó a España y por qué no es del Sistema Internacional.',
    h1: 'Una hectárea son 10.000 m²: la unidad de tierra que se inventó por ley',
    intro,
    question: '¿Cuántos metros cuadrados tiene una hectárea?',
    answer: 'Una hectárea tiene 10.000 metros cuadrados: un cuadrado de 100 × 100 metros. Son cien áreas, o la centésima parte de un kilómetro cuadrado.',
    faqs: [
      { q: '¿Cuántos metros cuadrados tiene una hectárea?', a: 'Una hectárea tiene 10.000 metros cuadrados: un cuadrado de 100 × 100 metros. Son cien áreas, o la centésima parte de un kilómetro cuadrado.' },
      { q: '¿Quién inventó la hectárea?', a: 'La Francia revolucionaria, al crear el sistema métrico. Un decreto de 1793 definió una unidad de tierra de 100 × 100 metros, y la ley del 7 de abril de 1795 fijó el área en 100 m² y los prefijos de los que sale la hectárea, que son cien áreas.' },
      { q: '¿Por qué se llama hectárea?', a: 'Porque es un «hecto-área»: cien áreas. Hecto viene del griego hekatón, «cien», y área del latín area, «superficie». El área es un cuadrado de 10 × 10 metros, 100 m².' },
      { q: '¿Es la hectárea una unidad del Sistema Internacional?', a: 'No. La unidad de superficie del Sistema Internacional es el metro cuadrado. La hectárea es una unidad ajena al sistema, equivalente a un hectómetro cuadrado, que sigue siendo legal en España y en toda la Unión Europea para medir la tierra.' },
      { q: '¿Cuánto es un área y cuánto una centiárea?', a: 'Un área son 100 metros cuadrados y una centiárea, un metro cuadrado. Una hectárea tiene 100 áreas y 10.000 centiáreas.' },
      { q: '¿Desde cuándo se usa la hectárea en España?', a: 'Es legal desde la Ley de Pesas y Medidas del 19 de julio de 1849, pero no fue obligatoria de forma general hasta el 1 de julio de 1880, después de varias prórrogas. Sustituyó a la fanega y a las demás medidas agrarias de cada provincia.' },
    ],
    linkLabel: 'El origen de la hectárea',
  };
  }

  // English mirror (universal topic). Preset over the Crystal Palace athletics
  // stadium in London; the Spanish adoption story gives way to who uses the
  // hectare today.
  const conv = '/en/hectares-to-square-meters/';
  const hub = '/en/area-units/';
  const track = 'lat=51.41916&lon=-0.0688&z=17';
  const intro = `      <p>
        <b>A hectare is 10,000 square metres</b>: a square 100 metres on each side, a hundred
        ares, a hundredth of a square kilometre, or 2.47 acres. And unlike almost every land
        measure before it, it did not come from the field but from a desk: revolutionary France
        invented it, by law, between 1793 and 1795. The odd part is that France invented it
        <b>twice</b>, under two different names, and that the law that created it never writes
        the word "hectare".
      </p>
      <p>
        The circle on the map is <b><a href="/en/?ha=1&${track}">one hectare</a></b> over the
        athletics stadium at Crystal Palace, in London. That is no accident: a standard 400-metre
        running track encloses almost exactly one hectare (1.03). Drag it to a place you know.
        This article is part of <a href="${hub}">area units and where they come from</a>,
        alongside <a href="/en/how-big-is-an-acre/">the acre</a>, which measures a day of work.
        If you only want the number, the <a href="${conv}?a=1&u=ha">area converter</a> does it
        instantly.
      </p>

      <h2>1793: when the are was a hectare</h2>
      <p>
        The first attempt dates from 1793. The decree of 1 August that year, which launched the
        provisional metric system, defined the unit of land area under the name
        <b><i>are</i></b>, from Latin <i>area</i>, and made it a square <b>one hundred metres on
        each side</b>. In other words, the original are was 10,000 m², what we now call a
        hectare. Its subdivisions were the <i>déciare</i>, 1,000 m², and the <i>centiare</i>,
        which was a square ten metres on each side.
      </p>
      <p>
        That size was not arbitrary. A hundred-metre square was close to what a French farmer
        already worked with: the <i>arpent</i>, which ranged from
        <a href="${conv}?a=3419&u=m2">3,419</a> to <a href="${conv}?a=5107&u=m2">5,107 m²</a>
        depending on its type. The new unit was worth two or three of the old ones.
      </p>

      <h2>1795: the law that shrank the are and never wrote "hectare"</h2>
      <p>
        Two years later, the law of 18 Germinal, Year III, <b>7 April 1795</b>, reorganised the
        whole system and changed its mind. Article 5 defines the <i>are</i> as the measure of
        area for land, "equal to a square ten metres on each side": <b>100 m²</b>, a hundred
        times smaller than in 1793. The name stayed; the size did not.
      </p>
      <p>
        The same law created the prefixes <i>déca</i>, <i>hecto</i>, <i>kilo</i> and
        <i>myria</i>, and simply said that the names of the other measures would be formed the
        same way. So the hectare is not written in it: it is implied. <b>Hecto</b> comes from
        Greek <i>hekatón</i>, "hundred", and <b>hecto + are</b> gives hectare: a hundred ares.
        The word is first recorded three months later, in July 1795, in a newspaper for farmers.
      </p>
      <p>
        One detail captures the period: that same 1795 law is the one that suspended decimal
        time "indefinitely", the ten-hour day of hundred-minute hours. Of the Revolution's
        decimal inventions, the metre, the litre, the gram and the hectare survived; the clock
        did not.
      </p>

      <h2>Why the hectare won and the are did not</h2>
      <p>
        Because a 100 m² are turned out too small for farmland. A football pitch is 71 ares, and
        a modest fifty-hectare farm would be 5,000. The useful unit was exactly the one the law
        did not name, a hundred ares, and it ended up naming everything: nobody says a million
        ares have burned.
      </p>
      <table class="equiv-table">
        <thead><tr><th>Unit</th><th>How much</th><th>Where it is used</th></tr></thead>
        <tbody>
          <tr><td>Centiare</td><td>1 m²</td><td>A 1 × 1 m square</td></tr>
          <tr><td><a href="${conv}?a=100&u=m2">Are</a></td><td>100 m²</td><td>A 10 × 10 m square</td></tr>
          <tr><td><a href="${conv}?a=1000&u=m2">Decare</a></td><td>1,000 m²</td><td>The Greek <i>stremma</i>, the Turkish <i>dönüm</i> and the Norwegian <i>mål</i></td></tr>
          <tr><td><a href="/en/1-hectare/">Hectare</a></td><td>10,000 m²</td><td>Land almost everywhere</td></tr>
          <tr><td><a href="/en/100-hectares/">Square kilometre</a></td><td>100 hectares</td><td>Towns, countries, big wildfires</td></tr>
        </tbody>
      </table>

      <h2>1800: the attempt to call it an arpent</h2>
      <p>
        The Greek names sounded strange to the French, and the government gave way. A decree of
        4 November 1800 allowed "French" names for the new measures: the hectare could be called
        an <i>arpent</i> and the are a <i>perche carrée</i>. The hectare spent forty years with
        two names, until a law of 1837 made the metric system, with its own names, compulsory
        from 1 January 1840.
      </p>

      <h2>Not an SI unit, and since 2026 a little less of one</h2>
      <p>
        The SI unit of area is the square metre. The hectare is a long-standing guest: the
        International Committee for Weights and Measures adopted the are, the hectare and their
        symbols in 1879, and for decades the official SI Brochure listed it among the non-SI
        units "accepted for use with" the system.
      </p>
      <p>
        That changed in <b>June 2026</b>. The International Bureau of Weights and Measures
        updated the brochure and dropped that label: the hectare now sits in a plain list of
        "non-SI units", as a <b>historical name</b> for a decimal multiple, the square
        hectometre. It is neither banned nor discouraged; it simply no longer has a special
        status.
      </p>
      <p>
        In practice nothing changes. European law authorises the are for measuring farmland and
        building land and adds that its multiple of a hundred is called a hectare, and it remains
        the unit of land across the European Union.
      </p>

      <h2>Where the hectare rules, and where the acre does</h2>
      <p>
        Spain made the hectare legal in 1849 and needed until 1 July 1880 to make it compulsory,
        because every province measured land its own way. The United Kingdom made it the primary
        unit for land on 1 October 1995, and Australia's property industry switched in 1987. The
        big territory left outside is the United States, which keeps
        <a href="/en/how-big-is-an-acre/">the acre</a>: a hectare is 2.47 acres.
      </p>

      <h2>A hectare in things you know</h2>
      <ul class="examples-list">
        <li>A <b>square 100 metres on each side</b>, or a circle with a radius of 56.4 metres.</li>
        <li>What a 400-metre <b>running track</b> encloses: 1.03 hectares.</li>
        <li><a href="/en/hectare-football-field/"><b>1.4 football pitches</b></a>: a 105 × 68
          metre pitch is only 0.71 hectares.</li>
        <li><a href="/en/how-big-is-an-acre/">2.47 acres</a>, or 107,639 square feet.</li>
        <li>And going up: <a href="/en/10-hectares/">10 hectares</a>,
          <a href="/en/100-hectares/">100 hectares</a> (a square kilometre) or
          <a href="/en/1000-hectares/">1,000 hectares</a>, drawn on the map.</li>
      </ul>

      <h2>Frequently asked questions about the hectare</h2>
      <dl class="faq">
        <dt>How many square metres are in a hectare?</dt>
        <dd>A hectare is <a href="${conv}?a=1&u=ha">10,000 square metres</a>: a square 100 metres
          on each side. It is a hundred ares, a hundredth of a square kilometre, or 2.47
          acres.</dd>

        <dt>Who invented the hectare?</dt>
        <dd>Revolutionary France, when it created the metric system. A decree of 1793 defined a
          land unit of 100 × 100 metres, and the law of 7 April 1795 fixed the are at 100 m² and
          the prefixes that give the hectare, which is a hundred ares.</dd>

        <dt>Why is it called a hectare?</dt>
        <dd>Because it is a "hecto-are": a hundred ares. Hecto comes from Greek hekatón,
          "hundred", and are from Latin area. An are is a 10 × 10 metre square, 100 m².</dd>

        <dt>Is the hectare an SI unit?</dt>
        <dd>No. The SI unit of area is the square metre. The hectare is a non-SI unit, equal to
          one square hectometre, that remains the legal unit for land across the European Union
          and most of the world.</dd>

        <dt>What is an are?</dt>
        <dd>An are is <a href="${conv}?a=100&u=m2">100 square metres</a>, a 10 × 10 metre square.
          A hectare is 100 ares, and a centiare is one square metre.</dd>

        <dt>Which countries use hectares?</dt>
        <dd>Almost all of them. The hectare is the unit of land in the European Union, the United
          Kingdom since 1995, Australia and most of the world. The main exception is the United
          States, which measures land in acres.</dd>
      </dl>
      <p>
        Want to see one? Type any number of hectares into the <a href="/en/">Hectareometer</a>
        and it is drawn to scale over your city, or <a href="/en/measure-area/">measure an
        area</a> by drawing it yourself. The whole story, with the acre, is in
        <a href="${hub}">area units</a>; and the story of the other great unit born from that
        same law is in <a href="/en/origin-of-the-metre/">the origin of the metre</a>.
      </p>`;
  return {
    key: 'origen-de-la-hectarea', lang: 'en', ha: 1,
    family: 'hectareas', published: '2026-11-13', modified: '2026-11-13',
    slug: 'origin-of-the-hectare',
    path: HECTARE_ALTERNATES.en, alternates: HECTARE_ALTERNATES,
    presetExtra: ' var PRESET_ZOOM = 17; var PRESET_LAT = 51.41916; var PRESET_LON = -0.0688;',
    title: 'The origin of the hectare: 10,000 m² invented by law in 1795 | Hectareometer',
    description: 'A hectare is 10,000 m², a hundred ares. Revolutionary France invented it twice: in 1793 it was called the "are", and the 1795 law that fixed it never writes the word. How it spread, and why it is not an SI unit.',
    h1: 'A hectare is 10,000 m²: the land unit that was invented by law',
    intro,
    question: 'How many square metres are in a hectare?',
    answer: 'A hectare is 10,000 square metres: a square 100 metres on each side. It is a hundred ares, a hundredth of a square kilometre, or 2.47 acres.',
    faqs: [
      { q: 'How many square metres are in a hectare?', a: 'A hectare is 10,000 square metres: a square 100 metres on each side. It is a hundred ares, a hundredth of a square kilometre, or 2.47 acres.' },
      { q: 'Who invented the hectare?', a: 'Revolutionary France, when it created the metric system. A decree of 1793 defined a land unit of 100 × 100 metres, and the law of 7 April 1795 fixed the are at 100 m² and the prefixes that give the hectare, which is a hundred ares.' },
      { q: 'Why is it called a hectare?', a: 'Because it is a "hecto-are": a hundred ares. Hecto comes from Greek hekatón, "hundred", and are from Latin area. An are is a 10 × 10 metre square, 100 m².' },
      { q: 'Is the hectare an SI unit?', a: 'No. The SI unit of area is the square metre. The hectare is a non-SI unit, equal to one square hectometre, that remains the legal unit for land across the European Union and most of the world.' },
      { q: 'What is an are?', a: 'An are is 100 square metres, a 10 × 10 metre square. A hectare is 100 ares, and a centiare is one square metre.' },
      { q: 'Which countries use hectares?', a: 'Almost all of them. The hectare is the unit of land in the European Union, the United Kingdom since 1995, Australia and most of the world. The main exception is the United States, which measures land in acres.' },
    ],
    linkLabel: 'The origin of the hectare',
  };
}

// ---- acre landings (/en/half-an-acre/, /en/5-acres/…) ------------------------
//
// English-only by design (the acre is the reader's unit there; Spanish pages
// keep hectares): «how big is N acres» is searched ~20 times more than «how big
// is N hectares» in the US (Semrush, 2026-12-02: 5 acres 2.400/mo, 10 acres
// 1.900, 100 acres 1.900, 2 and 40 acres 1.600, 20 acres 1.300, half an acre
// 1.000, 1.000 acres 720). One acre has its own article (/en/how-big-is-an-acre/),
// so it is not repeated here. The tool opens in acres (PRESET_UNIT) over Times
// Square, and the ladder counts AMERICAN football fields, which is what "a
// football field" means to this reader.
// Comparisons, checked 2026-11-11 / 2026-12-02: American football field with
// end zones 360 × 160 ft = 57.600 ft² (NFL Rule 1); NBA court 94 × 50 ft;
// tennis doubles court 78 × 36 ft; Sydney Opera House 1,8 ha (4,4 acres);
// Colosseum footprint 2,4 ha (6 acres); MCG playing field ~2 ha; Tower of
// London almost 12 acres; Windsor Castle grounds 13 acres; White House grounds
// 18 acres; Pentagon 28,7 acres; Buckingham Palace garden 39 acres (Royal
// Collection Trust); Taj Mahal complex 42 acres; Disneyland Park about 100
// acres; Vatican City 44 ha (109 acres); Central Park 843 acres; Hyde Park 350
// acres; Monaco 208 ha (514 acres).
const ACRE_M2 = 4046.8564224;
const US_FIELD_FT2 = 57600;
const FT2_M2 = 0.09290304;
const ACRE_CENTER = { lat: 40.758, lon: -73.9855 }; // Times Square
const ACRE_QUANTITIES = [
  { n: 0.5, slug: 'half-an-acre', label: 'Half an acre', examples: [
    'about 38% of an American football field, end zones included (57,600 sq ft)',
    'four and a half NBA basketball courts (94 × 50 ft each)',
    'almost eight tennis courts (78 × 36 ft each, doubles)',
  ] },
  { n: 2, examples: [
    'one and a half American football fields, end zones included',
    'almost half the Sydney Opera House site (4.4 acres)',
    'about a third of the Colosseum\'s footprint in Rome (6 acres)',
  ] },
  { n: 5, examples: [
    'almost four American football fields, end zones included',
    'the playing field of the Melbourne Cricket Ground (about 5 acres)',
    'a little less than the Colosseum\'s footprint in Rome (6 acres)',
  ] },
  { n: 10, examples: [
    'seven and a half American football fields, end zones included',
    'a little less than the Tower of London (almost 12 acres)',
    'three quarters of the grounds of Windsor Castle (13 acres)',
  ] },
  { n: 20, examples: [
    'fifteen American football fields, end zones included',
    'a little more than the White House grounds (18 acres)',
    'two-thirds of the Pentagon building\'s footprint (29 acres)',
  ] },
  { n: 40, examples: [
    'thirty American football fields, end zones included',
    'the garden of Buckingham Palace (39 acres)',
    'almost the whole Taj Mahal complex (42 acres)',
    'the "forty acres and a mule" promised to freed families in 1865',
  ] },
  { n: 100, examples: [
    'seventy-six American football fields, end zones included',
    'Disneyland Park in Anaheim (about 100 acres)',
    'almost all of Vatican City (109 acres)',
  ] },
  { n: 1000, examples: [
    'a little more than Central Park in New York (843 acres)',
    'almost three Hyde Parks in London (350 acres each)',
    'almost twice the whole of Monaco (514 acres)',
  ] },
];

function acreSlug(q) {
  return q.slug || `${q.n}-acres`;
}

function acrePath(q) {
  return `/en/${acreSlug(q)}/`;
}

function acreLabel(q) {
  return q.label || `${fmt(q.n, 0, 'en')} acres`;
}

function zoomForHaAt(ha, lat) {
  const diameter = 2 * Math.sqrt((ha * 10000) / Math.PI);
  const mppAtZoom0 = 156543.03392 * Math.cos((lat * Math.PI) / 180);
  const zoom = Math.floor(Math.log2((MAP_MIN_WIDTH_PX * mppAtZoom0) / diameter));
  return Math.max(2, Math.min(18, zoom));
}

// Comparison ladder for the acre landings: American football fields first,
// then the same sourced references as the hectare landings, then the figure
// in square feet and hectares (linking to the area converter).
function acreLadderHtml(q) {
  const ha = q.n * ACRE_M2 / 10000;
  const ft2 = q.n * 43560;
  const fields = ft2 / US_FIELD_FT2;
  const fieldsText = fields < 10 ? fmt(fields, 1, 'en') : fmt(Math.round(fields), 0, 'en');
  const fieldsLabel = fields >= 0.95 && fields < 1.05 ? 'American football field' : 'American football fields';
  const squares = Math.min(40, Math.floor(fields));
  const half = fields - Math.floor(fields) >= 0.3 && squares < 40 ? '<i class="half"></i>' : '';
  const pict = fields >= 1 ? `<span class="pict" aria-hidden="true">${'<i></i>'.repeat(squares)}${half}</span>` : '';
  const rungs = [`      <a class="rung" href="/en/how-big-is-a-football-field/"><span class="ic">${ICONS.field}</span><span class="t"><span class="n">${fieldsText} ${fieldsLabel}</span><span class="d">360 × 160 ft each, end zones included</span>${pict}</span><span class="go">›</span></a>`];
  const ui = UI.en;
  LADDER_REFS.en
    .filter(r => !r.only || ha <= r.only[1])
    .map(r => ({ r, ratio: ha / r.ha }))
    .filter(x => x.ratio >= 0.08 && x.ratio <= 400)
    .sort((a, b) => Math.abs(Math.log10(a.ratio) - 0.7) - Math.abs(Math.log10(b.ratio) - 0.7))
    .slice(0, 3)
    .sort((a, b) => a.r.ha - b.r.ha)
    .forEach(({ r, ratio }) => {
      const pct = fmt(Math.round(ratio * 100), 0, 'en');
      const label = ratio >= 1.5 ? `${ratio < 10 ? fmt(ratio, 1, 'en') : fmt(Math.round(ratio), 0, 'en')} ${r.many}`
        : ratio >= 0.95 ? (r.about || ui.ladderAbout(r.one))
        : (r.pct ? r.pct(pct) : ui.ladderPct(pct, r.one));
      rungs.push(`      <div class="rung"><span class="ic">${ICONS[r.icon]}</span><span class="t"><span class="n">${escapeHtml(label)}</span><span class="d">${escapeHtml(r.d)}</span></span></div>`);
    });
  const haText = ha < 10 ? fmt(ha, 2, 'en') : fmt(Math.round(ha), 0, 'en');
  rungs.push(`      <a class="rung" href="${converterPath('en')}?a=${q.n}&amp;u=acre"><span class="ic">${ICONS.grid}</span><span class="t"><span class="n">${fmt(ft2, 0, 'en')} sq ft</span><span class="d">${haText} hectares · ${fmt(q.n * ACRE_M2, 0, 'en')} m²</span></span><span class="go">›</span></a>`);
  return `      <h2 class="eyebrow">${escapeHtml(acreLabel(q))} in familiar things</h2>
      <div class="ladder">
${rungs.join('\n')}
      </div>`;
}

function acreRelatedHtml(current) {
  return ['        <li><a href="/en/how-big-is-an-acre/">1 acre</a></li>']
    .concat(ACRE_QUANTITIES.filter(q => q !== current).map(q => `        <li><a href="${acrePath(q)}">${escapeHtml(acreLabel(q))}</a></li>`))
    .concat('        <li><a href="/en/how-big-is-a-football-field/">How big is a football field?</a></li>')
    .concat(`        <li><a href="${sqftPath(10000)}">10,000 square feet</a></li>`)
    .concat(`        <li><a href="${converterPath('en')}?a=1&amp;u=acre">Acres to hectares</a></li>`)
    .join('\n');
}

function acrePage(q) {
  const n = q.n;
  const ha = n * ACRE_M2 / 10000;
  const m2 = n * ACRE_M2;
  const ft2 = n * 43560;
  const fields = ft2 / US_FIELD_FT2;
  const sideFt = Math.sqrt(ft2);
  const sideM = Math.sqrt(m2);
  const radiusFt = Math.sqrt(ft2 / Math.PI);
  const radiusM = Math.sqrt(m2 / Math.PI);
  const label = acreLabel(q);
  const lower = q.label ? 'half an acre' : label;
  const verb = q.label ? 'is' : 'is';
  const haText = ha < 10 ? fmt(ha, 2, 'en') : fmt(Math.round(ha), 0, 'en');
  const fieldsText = fields < 10 ? fmt(fields, 1, 'en') : fmt(Math.round(fields), 0, 'en');
  const sqft = fmt(ft2, 0, 'en');
  const len = (ft, m) => `${fmt(Math.round(ft), 0, 'en')} feet (${fmt(Math.round(m), 0, 'en')} m)`;
  const zoom = zoomForHaAt(ha, ACRE_CENTER.lat);
  const intro = `      <p>
        <b>${label} ${verb} ${sqft} square feet</b>, or ${haText} hectares (${fmt(Math.round(m2), 0, 'en')} m²).
        That is about <b>${fieldsText} American football ${fields >= 0.95 && fields < 1.05 ? 'field' : 'fields'}</b>, counting
        the end zones. A figure like that is hard to picture, so the map above draws it to scale over
        Times Square: drag it to your own street, or type another number of acres.
      </p>
      <p>To picture it, <b>${lower}</b> ${verb} roughly the same as:</p>
      <ul class="examples-list">
${q.examples.map(e => '        <li>' + e + '</li>').join('\n')}
      </ul>
      <table class="equiv-table">
        <thead><tr><th>${escapeHtml(label)} equals</th><th>Unit</th></tr></thead>
        <tbody>
          <tr><td><b>${sqft}</b></td><td>square feet</td></tr>
          <tr><td><b>${fmt(Math.round(n * 4840), 0, 'en')}</b></td><td>square yards</td></tr>
          <tr><td><b>${fmt(Math.round(m2), 0, 'en')}</b></td><td>square metres</td></tr>
          <tr><td><b>${haText}</b></td><td><a href="/en/1-hectare/">hectares</a></td></tr>
          <tr><td><b>${fmt(n / 640, n >= 640 ? 2 : 4, 'en')}</b></td><td>square miles</td></tr>
          <tr><td><b>${fieldsText}</b></td><td><a href="/en/how-big-is-a-football-field/">American football fields</a> (with end zones)</td></tr>
          <tr><td><b>${fmt(m2 / FOOTBALL_FIELD_M2, m2 / FOOTBALL_FIELD_M2 < 10 ? 1 : 0, 'en')}</b></td><td><a href="/en/hectare-football-field/">soccer pitches</a> (105 × 68 m)</td></tr>
        </tbody>
      </table>
      <p>
        Where does the odd number come from? An acre was the land a team of oxen could plough in a
        day, one furlong by one chain: the whole story is in <a href="/en/how-big-is-an-acre/">how big
        is an acre</a>. To convert any amount, use the
        <a href="${converterPath('en')}?a=${n}&amp;u=acre">area converter</a>; to measure a plot you
        know, <a href="${measurePath('en')}">draw it on the map</a>.
      </p>`;
  const faqs = [
    { q: `How big is ${lower}?`, a: `${label} ${verb} ${sqft} square feet, ${haText} hectares or ${fmt(Math.round(m2), 0, 'en')} square metres: about ${fieldsText} American football fields, end zones included.` },
    { q: `How many football fields ${verb} ${lower}?`, a: `About ${fieldsText} American football fields counting the end zones (each field is 360 × 160 ft, 57,600 sq ft or 1.32 acres), or ${fmt(m2 / FOOTBALL_FIELD_M2, m2 / FOOTBALL_FIELD_M2 < 10 ? 1 : 0, 'en')} soccer pitches of 105 × 68 m.` },
    { q: `How long is each side of ${lower}?`, a: `As a square, ${lower} measures ${len(sideFt, sideM)} on each side. Drawn as a circle, which is what the map does, it has a radius of ${len(radiusFt, radiusM)}.` },
  ];
  const title = q.label
    ? `How big is half an acre? ${sqft} sq ft, drawn on a map | Hectareometer`
    : `How big is ${label}? ${sqft} sq ft, drawn on a map | Hectareometer`;
  return {
    key: `acres-${n}`, lang: 'en', ha, unit: 'acre',
    landingPath: acrePath(q), slug: acreSlug(q),
    title,
    description: `${label} ${verb} ${sqft} square feet, ${haText} hectares or about ${fieldsText} American football fields. See it drawn to scale on a real map, over your own town.`,
    h1: `${label} ${verb} ${sqft} square feet`,
    h1Html: `${label} ${verb} <span class="u">${sqft} sq ft</span>`,
    sub: `A square ${len(sideFt, sideM)} on each side, or a circle with a ${len(radiusFt, radiusM)} radius. Drag the map to your street to see it to scale.`,
    intro, faqs,
    question: faqs[0].q, answer: faqs[0].a,
    linkLabel: label,
    ladderOverride: acreLadderHtml(q),
    relatedHeading: 'See other amounts of acres',
    relatedHtml: acreRelatedHtml(q),
    presetExtra: ` var PRESET_UNIT = 'acre'; var PRESET_AMOUNT = ${n}; var PRESET_ZOOM = ${zoom}; var PRESET_LAT = ${ACRE_CENTER.lat}; var PRESET_LON = ${ACRE_CENTER.lon};`,
  };
}

const ACRE_PAGES = ACRE_QUANTITIES.map(acrePage);

// ---- square-feet landings (/en/1000-square-feet/…) ---------------------------
//
// Slot P2 of the plan of 2026-12-02, English only: «how big is N square feet»
// in the US (Semrush, 2026-12-21, all with KD ≤ 33): 300, 500 and 1.000 sq ft
// 2.400/mo each; 100, 200 and 400 1.900; 600 and 2.000 1.600; 150 and 250
// 1.300; 700 1.000; 350 880; 800, 1.500 and 5.000 720; 10.000 590.
// The reader thinks in rooms, flats and garages, so the answer is the side of
// the square, a room that size and how many familiar things fit. The tool
// opens in square feet at the deepest zoom over Times Square; no og:image or
// map placeholder (OpenStreetMap tiles stop at zoom 19, too far out for a
// room), so these pages share the logo image.
// Reference sizes: bed sizes are the US mattress standards (queen 60 × 80 in,
// king 76 × 80 in); parking stall 9 × 18 ft and two-car garage 20 × 20 ft are
// common US minimums, not a single national standard, and the copy says so;
// bowling lane 60 ft × 41.5 in (USBC); 40-ft ISO container 8 × 40 ft;
// squash court 9.75 × 6.4 m (World Squash); pickleball court 20 × 44 ft (USA
// Pickleball); volleyball court 18 × 9 m (FIVB); tennis doubles court 78 × 36
// ft (ITF); NBA court 94 × 50 ft; baseball infield 90 × 90 ft between bases;
// Olympic pool 50 × 25 m; American football field 360 × 160 ft (NFL Rule 1).
// Census Bureau, Characteristics of New Housing 2025, read 2026-12-21: median
// multifamily unit built for rent 1.000 sq ft, median single-family home
// completed 2.142 sq ft — https://www.census.gov/construction/chars/highlights.html
const SQFT_QUANTITIES = [100, 150, 200, 250, 300, 350, 400, 500, 600, 700, 800, 1000, 1500, 2000, 5000, 10000];
const SQFT_HOUSING_SRC = 'https://www.census.gov/construction/chars/highlights.html';
const SQFT_REFS = [
  { ft2: 33.3, a: 'a', one: 'queen-size bed', many: 'queen-size beds', d: '60 × 80 in' },
  { ft2: 42.2, a: 'a', one: 'king-size bed', many: 'king-size beds', d: '76 × 80 in' },
  { ft2: 162, a: 'a', one: 'parking space', many: 'parking spaces', d: '9 × 18 ft, a common US stall', icon: 'grid' },
  { ft2: 207.5, a: 'a', one: 'bowling lane', many: 'bowling lanes', d: '60 ft × 41.5 in, foul line to pins' },
  { ft2: 320, a: 'a', one: 'shipping container', many: 'shipping containers', d: 'the 40-foot kind, 8 × 40 ft' },
  { ft2: 400, a: 'a', one: 'two-car garage', many: 'two-car garages', d: '20 × 20 ft, a common minimum' },
  { ft2: 672, a: 'a', one: 'squash court', many: 'squash courts', d: '32 × 21 ft' },
  { ft2: 880, a: 'a', one: 'pickleball court', many: 'pickleball courts', d: '20 × 44 ft' },
  { ft2: 1000, a: 'a', one: 'new US rental apartment', many: 'new US rental apartments', d: 'median unit built for rent in 2025, Census Bureau', src: true },
  { ft2: 1744, a: 'a', one: 'volleyball court', many: 'volleyball courts', d: '59 × 29.5 ft, or 18 × 9 m' },
  { ft2: 2142, a: 'a', one: 'new American house', many: 'new American houses', d: 'median single-family home completed in 2025, Census Bureau', src: true },
  { ft2: 2808, a: 'a', one: 'tennis court', many: 'tennis courts', d: '78 × 36 ft, doubles lines' },
  { ft2: 4700, a: 'an', one: 'NBA basketball court', many: 'NBA basketball courts', d: '94 × 50 ft' },
  { ft2: 8100, a: 'a', one: 'baseball infield', many: 'baseball infields', d: '90 × 90 ft between the bases' },
  { ft2: 13455, a: 'an', one: 'Olympic swimming pool', many: 'Olympic swimming pools', d: '50 × 25 m' },
  { ft2: 57600, a: 'an', one: 'American football field', many: 'American football fields', d: '360 × 160 ft, end zones included', href: '/en/how-big-is-a-football-field/', icon: 'field' },
];

function sqftPath(n) {
  return `/en/${n}-square-feet/`;
}

function sqftLabel(n) {
  return `${fmt(n, 0, 'en')} square feet`;
}

// «3.1 parking spaces», «about one two-car garage», «57% of a pickleball court».
function sqftRel(n, r) {
  const ratio = n / r.ft2;
  if (ratio >= 0.95 && ratio < 1.05) return `about one ${r.one}`;
  if (ratio >= 1.05) return `${ratio < 10 && Math.round(ratio * 10) % 10 ? fmt(ratio, 1, 'en') : fmt(Math.round(ratio), 0, 'en')} ${r.many}`;
  return `${Math.round(ratio * 100)}% of ${r.a} ${r.one}`;
}

// Rooms with whole-foot sides and that exact area, squarest first, rounder
// numbers preferred: 500 → 20 × 25; 1.000 → 25 × 40, 20 × 50.
function sqftRooms(n) {
  const out = [];
  for (let a = Math.floor(Math.sqrt(n)); a >= 1; a--) {
    if (n % a) continue;
    const b = n / a;
    if (b / a > 3 || a === b) continue;
    out.push([a, b]);
  }
  const round = ([a, b]) => (a % 5 === 0 ? 0 : 1) + (b % 5 === 0 ? 0 : 1);
  return out.sort((x, y) => round(x) - round(y) || (x[1] / x[0]) - (y[1] / y[0])).slice(0, 2);
}

function sqftZoom(n) {
  const diameter = 2 * Math.sqrt((n * FT2_M2) / Math.PI);
  const mppAtZoom0 = 156543.03392 * Math.cos((ACRE_CENTER.lat * Math.PI) / 180);
  return Math.max(2, Math.min(21, Math.floor(Math.log2((MAP_MIN_WIDTH_PX * mppAtZoom0) / diameter))));
}

function sqftLadderHtml(n) {
  const parking = SQFT_REFS.find(r => r.one === 'parking space');
  const spaces = n / parking.ft2;
  const pict = spaces >= 1 ? `<span class="pict" aria-hidden="true">${'<i></i>'.repeat(Math.min(40, Math.floor(spaces)))}${spaces - Math.floor(spaces) >= 0.3 && spaces < 40 ? '<i class="half"></i>' : ''}</span>` : '';
  const rungs = [`      <div class="rung"><span class="ic">${ICONS.grid}</span><span class="t"><span class="n">${escapeHtml(capFirst(sqftRel(n, parking)))}</span><span class="d">${escapeHtml(parking.d)}</span>${pict}</span></div>`];
  SQFT_REFS.filter(r => r !== parking)
    .map(r => ({ r, ratio: n / r.ft2 }))
    .filter(x => x.ratio >= 0.1 && x.ratio <= 40)
    .sort((a, b) => Math.abs(Math.log10(a.ratio) - 0.3) - Math.abs(Math.log10(b.ratio) - 0.3))
    .slice(0, 3)
    .sort((a, b) => a.r.ft2 - b.r.ft2)
    .forEach(({ r }) => {
      const inner = `<span class="ic">${ICONS[r.icon || 'city']}</span><span class="t"><span class="n">${escapeHtml(capFirst(sqftRel(n, r)))}</span><span class="d">${escapeHtml(r.d)}</span></span>`;
      rungs.push(r.href ? `      <a class="rung" href="${r.href}">${inner}<span class="go">›</span></a>` : `      <div class="rung">${inner}</div>`);
    });
  const m2 = n * FT2_M2;
  rungs.push(`      <a class="rung" href="${converterPath('en')}?a=${n}&amp;u=ft2"><span class="ic">${ICONS.grid}</span><span class="t"><span class="n">${fmt(m2, m2 < 100 ? 1 : 0, 'en')} m²</span><span class="d">${fmt(n / 9, 1, 'en')} square yards · ${fmt(n / 43560, 4, 'en')} acres</span></span><span class="go">›</span></a>`);
  return `      <h2 class="eyebrow">${escapeHtml(sqftLabel(n))} in familiar things</h2>
      <div class="ladder">
${rungs.join('\n')}
      </div>`;
}

function sqftRelatedHtml(current) {
  return SQFT_QUANTITIES.filter(n => n !== current).map(n => `        <li><a href="${sqftPath(n)}">${escapeHtml(sqftLabel(n))}</a></li>`)
    .concat('        <li><a href="/en/half-an-acre/">Half an acre</a></li>')
    .concat('        <li><a href="/en/how-big-is-an-acre/">1 acre</a></li>')
    .concat(`        <li><a href="${converterPath('en')}?a=1000&amp;u=ft2">Square feet to square meters</a></li>`)
    .join('\n');
}

function sqftPage(n) {
  const m2 = n * FT2_M2;
  const ha = m2 / 10000;
  const label = sqftLabel(n);
  const side = Math.sqrt(n);
  const sideText = Number.isInteger(side) ? String(side) : fmt(side, 1, 'en');
  const sideM = Math.sqrt(m2);
  const radiusFt = Math.sqrt(n / Math.PI);
  const radiusM = Math.sqrt(m2 / Math.PI);
  const m2Text = fmt(m2, m2 < 100 ? 1 : 0, 'en');
  const square = `${sideText} × ${sideText} ft square`;
  const rooms = sqftRooms(n).map(([a, b]) => `${a} × ${b} ft`);
  const roomsText = rooms.length ? rooms.join(' or ') : '';
  const roomWord = n >= 3000 ? 'lot' : 'room';
  const parking = SQFT_REFS.find(r => r.one === 'parking space');
  const inRange = SQFT_REFS.map(r => ({ r, ratio: n / r.ft2 })).filter(x => x.ratio >= 0.15 && x.ratio <= 25);
  const best = inRange.filter(x => x.r !== parking)
    .sort((a, b) => Math.abs(Math.log10(a.ratio)) - Math.abs(Math.log10(b.ratio)))
    .slice(0, 3)
    .sort((a, b) => a.r.ft2 - b.r.ft2);
  const closest = inRange.filter(x => x.r !== parking).sort((a, b) => Math.abs(Math.log10(a.ratio)) - Math.abs(Math.log10(b.ratio)))[0];
  const linked = r => r.href ? sqftRel(n, r).replace(r.one, `<a href="${r.href}">${r.one}</a>`).replace(r.many, `<a href="${r.href}">${r.many}</a>`) : sqftRel(n, r);
  const usesCensus = inRange.some(x => x.r.src);
  const rows = inRange.map(({ r }) => `          <tr><td>${capFirst(r.one)}</td><td>${fmt(r.ft2, r.ft2 < 100 || !Number.isInteger(r.ft2) ? 1 : 0, 'en')} sq ft (${escapeHtml(r.d)})</td><td><b>${capFirst(sqftRel(n, r))}</b></td></tr>`).join('\n');
  const zoom = sqftZoom(n);
  const intro = `      <p>
        <b>${label} is a ${square}</b> (${fmt(sideM, 1, 'en')} m on each side), or ${m2Text} square
        metres.${roomsText ? ` A ${roomWord} of ${roomsText} has exactly that area.` : ''} It is ${sqftRel(n, parking)},
        counting a common US stall of 9 × 18 ft.
      </p>
      <p>
        The map above draws ${label} to scale as a circle over Times Square. Switch it to
        <b>Satellite</b> to see it next to cars and rooftops, drag it to your own street, or type
        another number of square feet.
      </p>
      <p>To picture it, <b>${label}</b> is roughly:</p>
      <ul class="examples-list">
${best.map(({ r }) => `        <li>${capFirst(linked(r))} (${escapeHtml(r.d)}).</li>`).join('\n')}
      </ul>

      <h2>${label} compared with familiar things</h2>
      <table class="equiv-table equiv-table-wide">
        <thead><tr><th>Thing</th><th>Its size</th><th>${fmt(n, 0, 'en')} sq ft is</th></tr></thead>
        <tbody>
${rows}
        </tbody>
      </table>
      <p>
        Parking stalls and garages vary from one city code to the next, so take those two as typical
        sizes; the sports courts are rulebook dimensions.${usesCensus ? ` The housing figures are the
        Census Bureau's medians for homes finished in 2025
        (<a href="${SQFT_HOUSING_SRC}" rel="noopener">census.gov</a>).` : ''}
      </p>

      <h2>${label} in other units</h2>
      <table class="equiv-table">
        <thead><tr><th>${label} equals</th><th>Unit</th></tr></thead>
        <tbody>
          <tr><td><b>${m2Text}</b></td><td>square metres</td></tr>
          <tr><td><b>${fmt(n / 9, 1, 'en')}</b></td><td>square yards</td></tr>
          <tr><td><b>${fmt(n * 144, 0, 'en')}</b></td><td>square inches</td></tr>
          <tr><td><b>${fmt(n / 43560, 4, 'en')}</b></td><td><a href="/en/how-big-is-an-acre/">acres</a></td></tr>
          <tr><td><b>${sideText} ft</b> (${fmt(sideM, 1, 'en')} m)</td><td>on each side, as a square</td></tr>
          <tr><td><b>${fmt(radiusFt, 1, 'en')} ft</b> (${fmt(radiusM, 1, 'en')} m)</td><td>radius, as a circle</td></tr>
        </tbody>
      </table>
      <p>
        To convert any other amount, use the
        <a href="${converterPath('en')}?a=${n}&amp;u=ft2">area converter</a>; to measure a room, a
        yard or a lot you know, <a href="${measurePath('en')}">draw it on the map</a>.
      </p>`;
  const plainBest = best.map(({ r }) => `${sqftRel(n, r)} (${r.d})`);
  const faqs = [
    { q: `How big is ${label}?`, a: `${label} is a ${square}, ${fmt(sideM, 1, 'en')} metres on each side, or ${m2Text} square metres. That is ${sqftRel(n, parking)}, counting a common US stall of 9 × 18 ft.` },
    { q: `What does ${label} look like?`, a: `Roughly ${plainBest.join('; ')}.` },
    { q: `What are the dimensions of ${label}?`, a: rooms.length
      ? `As a square, ${sideText} × ${sideText} feet. As a rectangle, for example ${roomsText}. As a circle, which is how the map draws it, a radius of ${fmt(radiusFt, 1, 'en')} feet.`
      : `As a square, ${sideText} × ${sideText} feet. As a circle, which is how the map draws it, a radius of ${fmt(radiusFt, 1, 'en')} feet.` },
    { q: `How many square meters is ${label}?`, a: `${label} is ${m2Text} square metres, since one square foot is 0.0929 m². It is also ${fmt(n / 9, 1, 'en')} square yards.` },
  ];
  return {
    key: `sqft-${n}`, lang: 'en', ha, unit: 'ft2', noOg: true,
    landingPath: sqftPath(n), slug: `${n}-square-feet`,
    title: `How big is ${label}? A ${square}, drawn on a map | Hectareometer`,
    description: `${label} is a ${square} (${m2Text} m²): ${sqftRel(n, parking)}${closest ? `, or ${sqftRel(n, closest.r)}` : ''}. See it drawn to scale on a real map, over your own street.`,
    h1: `${label} is a ${square}`,
    h1Html: `${label} is a <span class="u">${square}</span>`,
    sub: `${roomsText ? `The same area as a ${roomWord} of ${rooms[0]}: ` : 'That is '}${m2Text} m². The map draws it as a circle with a ${fmt(radiusFt, 1, 'en')} ft radius; drag it to your own street.`,
    intro, faqs,
    question: faqs[0].q, answer: faqs[0].a,
    linkLabel: label,
    ladderOverride: sqftLadderHtml(n),
    relatedHeading: 'See other amounts of square feet',
    relatedHtml: sqftRelatedHtml(n),
    presetExtra: ` var PRESET_UNIT = 'ft2'; var PRESET_AMOUNT = ${n}; var PRESET_ZOOM = ${zoom}; var PRESET_LAT = ${ACRE_CENTER.lat}; var PRESET_LON = ${ACRE_CENTER.lon};`,
  };
}

const SQFT_PAGES = SQFT_QUANTITIES.map(sqftPage);

// How big is a football field? English-only article (the American field is
// the reader's unit of size: «how many acres is a football field» 14.800/mo,
// «how big is a football field» 8.100). Preset: the 1,32-acre field drawn over
// Lambeau Field, Green Bay.
// Sources (checked 2026-11-11 / 2026-12-02): NFL Rule 1, field 360 × 160 ft
// including end zones (https://en.wikipedia.org/wiki/American_football_field);
// the playing field between the goal lines is 300 × 160 ft = 1,10 acres;
// college and high-school fields have the same dimensions; soccer: the Laws of
// the Game allow 90-120 × 45-90 m and FIFA recommends 105 × 68 m.
function footballFieldArticle() {
  const conv = converterPath('en');
  const lambeau = 'lat=44.5014&lon=-88.06221&z=18';
  const intro = `      <p>
        <b>An American football field is 360 feet long and 160 feet wide</b>, end zones included:
        <b>57,600 square feet, or 1.32 acres</b>. Without the end zones, the 100 yards between the goal
        lines are 300 × 160 feet: 48,000 square feet, or 1.10 acres. In metric, the whole field is
        5,351 m², just over half a hectare.
      </p>
      <p>
        The circle on the map is <b><a href="/en/?a=1.32&amp;u=acre&amp;${lambeau}">1.32 acres</a></b> drawn on
        Lambeau Field, in Green Bay. Drag it to your neighbourhood, or type any number of acres to
        compare. If you want the full story of the acre itself, read
        <a href="/en/how-big-is-an-acre/">how big is an acre</a>.
      </p>

      <h2>Football field dimensions, at a glance</h2>
      <table class="equiv-table">
        <thead><tr><th>Field</th><th>Size</th><th>Area</th></tr></thead>
        <tbody>
          <tr><td>American football, end zones included</td><td>120 × 53⅓ yards (360 × 160 ft)</td><td>57,600 sq ft · <a href="${conv}?a=1.32&amp;u=acre">1.32 acres</a> · 0.54 ha</td></tr>
          <tr><td>American football, goal line to goal line</td><td>100 × 53⅓ yards (300 × 160 ft)</td><td>48,000 sq ft · 1.10 acres · 0.45 ha</td></tr>
          <tr><td>Each end zone</td><td>10 × 53⅓ yards (30 × 160 ft)</td><td>4,800 sq ft · 0.11 acres</td></tr>
          <tr><td>Soccer pitch (FIFA recommended)</td><td>105 × 68 m (115 × 74 yd)</td><td>7,140 m² · 1.76 acres · <a href="/en/hectare-football-field/">0.71 ha</a></td></tr>
        </tbody>
      </table>
      <p>
        NFL, college and high-school fields all share the same 360 × 160 ft rectangle; what changes
        are the hash marks and the goalposts, not the area. A soccer pitch is a third bigger, and
        it is not even a fixed size: the Laws of the Game allow anything from 90 to 120 metres long
        and 45 to 90 metres wide.
      </p>

      <h2>How many acres is a football field?</h2>
      <p>
        <b>1.32 acres</b> if you count the end zones, which is what most comparisons mean, and
        <b>1.10 acres</b> if you only count the 100 yards of play. Going the other way, <b>one acre is
        about three quarters of a football field</b> (76%), or 91% of the field without its end zones.
      </p>
      <table class="equiv-table">
        <thead><tr><th>Acres</th><th>Football fields (with end zones)</th></tr></thead>
        <tbody>
          <tr><td><a href="/en/half-an-acre/">Half an acre</a></td><td>0.38</td></tr>
          <tr><td><a href="/en/how-big-is-an-acre/">1 acre</a></td><td>0.76</td></tr>
          <tr><td><a href="/en/5-acres/">5 acres</a></td><td>3.8</td></tr>
          <tr><td><a href="/en/10-acres/">10 acres</a></td><td>7.6</td></tr>
          <tr><td><a href="/en/40-acres/">40 acres</a></td><td>30</td></tr>
          <tr><td><a href="/en/100-acres/">100 acres</a></td><td>76</td></tr>
          <tr><td><a href="/en/1000-acres/">1,000 acres</a></td><td>756</td></tr>
        </tbody>
      </table>

      <h2>Football fields as a unit of size</h2>
      <p>
        News reports love the football field because everybody has seen one. Here is how it holds
        up against a few famous places: Central Park, at 843 acres, is about <b>640 football
        fields</b>; the White House grounds, at 18 acres, are about <b>14</b>; and Vatican City, at
        109 acres, is about <b>82</b>. In the rest of the world the same trick is done with
        <a href="/en/hectare-football-field/">soccer pitches and hectares</a>: one hectare is 1.4
        soccer pitches, or 1.9 American football fields.
      </p>

      <h2>Frequently asked questions about football field size</h2>
      <dl class="faq">
        <dt>How big is a football field?</dt>
        <dd>An American football field is 360 feet long and 160 feet wide including the end zones:
          57,600 square feet, <a href="${conv}?a=1.32&amp;u=acre">1.32 acres</a> or 5,351 square
          metres. Between the goal lines it is 300 × 160 feet, 1.10 acres.</dd>

        <dt>How many acres is a football field?</dt>
        <dd>1.32 acres with the end zones and 1.10 acres without them. One acre is about three
          quarters of a football field.</dd>

        <dt>How many football fields are in an acre?</dt>
        <dd>About 0.76 of a football field with end zones, or 0.91 of the field between the goal
          lines. An acre is 43,560 square feet; a full field is 57,600.</dd>

        <dt>How many square feet is a football field?</dt>
        <dd>57,600 square feet including the end zones (360 × 160 ft), or 48,000 square feet for the
          100 yards between the goal lines (300 × 160 ft).</dd>

        <dt>Is a soccer field bigger than a football field?</dt>
        <dd>Yes. A soccer pitch of 105 × 68 metres, the size FIFA recommends, is 7,140 square metres or
          1.76 acres, about a third bigger than an American football field with its end zones.</dd>

        <dt>Are NFL and college football fields the same size?</dt>
        <dd>Yes. NFL, college and high-school fields are all 360 × 160 feet including the end zones.
          The differences are in the hash marks and the goalposts, not the area.</dd>
      </dl>
      <p>
        Want to compare any area? Type it in acres in the <a href="/en/?a=1.32&amp;u=acre">Hectareometer</a>
        and it is drawn over your town, or <a href="${measurePath('en')}">measure a field yourself</a>
        by drawing it on the map.
      </p>`;
  return {
    key: 'football-field', lang: 'en', ha: 0.5351, unit: 'acre',
    family: 'hectareas', published: '2026-12-02', modified: '2026-12-02',
    slug: 'how-big-is-a-football-field',
    path: '/en/how-big-is-a-football-field/',
    presetExtra: ' var PRESET_UNIT = \'acre\'; var PRESET_AMOUNT = 1.32; var PRESET_ZOOM = 18; var PRESET_LAT = 44.5014; var PRESET_LON = -88.06221;',
    title: 'How big is a football field? 1.32 acres (57,600 sq ft), drawn on a map | Hectareometer',
    description: 'An American football field is 360 × 160 ft with the end zones: 57,600 sq ft or 1.32 acres (1.10 acres without them). Acres to football fields table, soccer pitch comparison and the field drawn to scale.',
    h1: 'A football field is 1.32 acres: 57,600 square feet with the end zones',
    intro,
    question: 'How big is a football field?',
    answer: 'An American football field is 360 feet long and 160 feet wide including the end zones: 57,600 square feet, 1.32 acres or 5,351 square metres. Between the goal lines it is 300 × 160 feet, 1.10 acres.',
    faqs: [
      { q: 'How big is a football field?', a: 'An American football field is 360 feet long and 160 feet wide including the end zones: 57,600 square feet, 1.32 acres or 5,351 square metres. Between the goal lines it is 300 × 160 feet, 1.10 acres.' },
      { q: 'How many acres is a football field?', a: '1.32 acres with the end zones and 1.10 acres without them. One acre is about three quarters of a football field.' },
      { q: 'How many football fields are in an acre?', a: 'About 0.76 of a football field with end zones, or 0.91 of the field between the goal lines. An acre is 43,560 square feet; a full field is 57,600.' },
      { q: 'How many square feet is a football field?', a: '57,600 square feet including the end zones (360 × 160 ft), or 48,000 square feet for the 100 yards between the goal lines (300 × 160 ft).' },
      { q: 'Is a soccer field bigger than a football field?', a: 'Yes. A soccer pitch of 105 × 68 metres, the size FIFA recommends, is 7,140 square metres or 1.76 acres, about a third bigger than an American football field with its end zones.' },
      { q: 'Are NFL and college football fields the same size?', a: 'Yes. NFL, college and high-school fields are all 360 × 160 feet including the end zones. The differences are in the hash marks and the goalposts, not the area.' },
    ],
    linkLabel: 'How big is a football field?',
  };
}


// ---- place pages: «How big is Texas?», «¿Cuánto mide España?» ---------------
//
// Strategy of 2026-12-02 (phase 2): a named place drawn to scale over the
// reader's own city. Demand checked in Semrush the same day (US: how many acres
// is central park 6.600, greenland / amazon rainforest 6.600, texas / alaska /
// rhode island / yellowstone 5.400, disney world 3.600…; Spain: cuánto mide
// España 1.000, central park / el amazonas 390, madrid 320…). Every area is
// sourced (one URL per place below, checked 2026-12-02); when sources disagree
// the copy says so. EN shows US units (acres for parks, square miles for the
// rest), ES shows hectares or km². The tool opens in that unit over a reference
// city (New York in English, Madrid in Spanish, unless the place is there).
const SQMI_KM2 = 2.589988110336;
const PLACE_CITIES = {
  en: [
    { id: 'nyc', name: 'New York', lat: 40.758, lon: -73.9855 },
    { id: 'london', name: 'London', lat: 51.5074, lon: -0.1278 },
    { id: 'la', name: 'Los Angeles', lat: 34.0522, lon: -118.2437 },
    { id: 'chicago', name: 'Chicago', lat: 41.8781, lon: -87.6298 },
    { id: 'toronto', name: 'Toronto', lat: 43.6532, lon: -79.3832 },
    { id: 'sydney', name: 'Sydney', lat: -33.8688, lon: 151.2093 },
  ],
  es: [
    { id: 'madrid', name: 'Madrid', lat: 40.4169, lon: -3.7033 },
    { id: 'barcelona', name: 'Barcelona', lat: 41.3874, lon: 2.1686 },
    { id: 'cdmx', name: 'Ciudad de México', lat: 19.4326, lon: -99.1332 },
    { id: 'baires', name: 'Buenos Aires', lat: -34.6037, lon: -58.3816 },
    { id: 'bogota', name: 'Bogotá', lat: 4.711, lon: -74.0721 },
    { id: 'santiago', name: 'Santiago de Chile', lat: -33.4489, lon: -70.6693 },
  ],
};
const PLACE_EXTRA_OVER = {
  paris: { name: 'París', lat: 48.8566, lon: 2.3522 },
  texas: { name: 'Texas', lat: 31.4347, lon: -99.2818 },
};

// km2: the area drawn. kind: continent|country|state|city|park|island|nature|resort.
// noReal: no «where it really is» link (a circle over the pole cannot be drawn).
// en/es: only the languages that get a page. over: default city (id above or
// PLACE_EXTRA_OVER). approx: the figure is a definition-dependent estimate.
const PLACES = [
  { id: 'central-park', km2: 3.4115, acres: 843, lat: 40.7822, lon: -73.9653, kind: 'park', src: 'https://www.centralparknyc.org/about',
    en: { slug: 'how-big-is-central-park', name: 'Central Park', unit: 'acre', over: 'london',
      fact: 'Central Park covers 843 acres (341 hectares) in the middle of Manhattan: 2.5 miles long and half a mile wide.' },
    es: { slug: 'cuanto-mide-central-park', name: 'Central Park', unit: 'ha', over: 'madrid',
      fact: 'Central Park ocupa 341 hectáreas (843 acres) en mitad de Manhattan: unos 4 km de largo por 800 metros de ancho.' } },
  { id: 'texas', km2: 695662, mi2: 268596, lat: 31.4347, lon: -99.2818, kind: 'state', src: 'https://www.census.gov/geographies/reference-files/2010/geo/state-area.html',
    en: { slug: 'how-big-is-texas', name: 'Texas', unit: 'mi2',
      fact: 'Texas covers 268,596 square miles including its lakes and rivers (261,232 of land), the largest US state after Alaska.' } },
  { id: 'alaska', km2: 1723337, mi2: 665384, lat: 63.3462, lon: -152.8371, kind: 'state', src: 'https://www.census.gov/geographies/reference-files/2010/geo/state-area.html',
    en: { slug: 'how-big-is-alaska', name: 'Alaska', unit: 'mi2',
      fact: 'Alaska covers 665,384 square miles with its water (570,641 of land): two and a half times Texas.' } },
  { id: 'rhode-island', km2: 4001, mi2: 1545, lat: 41.5978, lon: -71.5253, kind: 'state', src: 'https://www.census.gov/geographies/reference-files/2010/geo/state-area.html',
    en: { slug: 'how-big-is-rhode-island', name: 'Rhode Island', unit: 'mi2',
      fact: 'Rhode Island covers 1,545 square miles, but a third of that is water, mostly Narragansett Bay: its land is only 1,034 square miles, the smallest of any US state.' } },
  { id: 'yellowstone', km2: 8991, mi2: 3472, lat: 44.6, lon: -110.5, kind: 'park', src: 'https://www.nps.gov/yell/planyourvisit/parkfacts.htm',
    en: { slug: 'how-big-is-yellowstone', name: 'Yellowstone National Park', short: 'Yellowstone', unit: 'mi2',
      fact: 'Yellowstone covers 2,221,766 acres (3,472 square miles) across Wyoming, Montana and Idaho. The Park Service itself notes that its area figures have never been scientifically verified.' } },
  { id: 'disney-world', km2: 101.17, acres: 25000, lat: 28.3853, lon: -81.5639, kind: 'resort', src: 'https://www.sec.gov/Archives/edgar/data/1744489/000174448925000155/dis-20250927.htm',
    en: { slug: 'how-big-is-disney-world', name: 'Walt Disney World', unit: 'acre',
      fact: 'Walt Disney World covers about 25,000 acres near Orlando, according to Disney\'s annual report: some 39 square miles holding four theme parks, two water parks, hotels and conservation land.' } },
  { id: 'disneyland', km2: 0.405, acres: 100, lat: 33.8121, lon: -117.919, kind: 'resort', approx: true, src: 'https://en.wikipedia.org/wiki/Disneyland',
    en: { slug: 'how-big-is-disneyland', name: 'Disneyland Park', short: 'Disneyland', unit: 'acre',
      fact: 'Disneyland Park, the original park in Anaheim, covers about 100 acres. Disney does not publish an official figure for the park alone, and some counts go as low as 85 acres.' } },
  { id: 'greenland', km2: 2166086, mi2: 836330, lat: 72, lon: -40, kind: 'country', src: 'https://stat.gl/publ/en/SA/201002/content/Geography.htm', polar: true,
    en: { slug: 'how-big-is-greenland', name: 'Greenland', unit: 'mi2',
      fact: 'Greenland covers 836,330 square miles (2,166,086 km²), and about four-fifths of it lies under the ice sheet.' },
    es: { slug: 'cuanto-mide-groenlandia', name: 'Groenlandia', unit: 'km2',
      fact: 'Groenlandia mide 2.166.086 km², y unas cuatro quintas partes están bajo el hielo.' } },
  { id: 'amazon', km2: 5500000, lat: -3.4653, lon: -62.2159, kind: 'nature', approx: true, src: 'https://en.wikipedia.org/wiki/Amazon_rainforest',
    en: { slug: 'how-big-is-the-amazon-rainforest', name: 'the Amazon rainforest', unit: 'mi2',
      fact: 'The Amazon rainforest covers about 2.1 million square miles (5.5 million km²) across nine countries; the whole Amazon basin is closer to 2.7 million (7 million km²), so the answer depends on where you draw the line.' },
    es: { slug: 'cuanto-mide-el-amazonas', name: 'la selva amazónica', unit: 'km2',
      fact: 'La selva amazónica ocupa unos 5,5 millones de km² repartidos entre nueve países; la cuenca entera del Amazonas ronda los 7 millones, así que la cifra depende de dónde se trace el límite.' } },
  { id: 'russia', km2: 17098246, mi2: 6601670, lat: 61.524, lon: 105.3188, kind: 'country', src: 'https://en.wikipedia.org/wiki/List_of_countries_and_dependencies_by_area', polar: true,
    en: { slug: 'how-big-is-russia', name: 'Russia', unit: 'mi2',
      fact: 'Russia covers 6,601,670 square miles (17,098,246 km²), the largest country on Earth, spread across eleven time zones.' },
    es: { slug: 'cuanto-mide-rusia', name: 'Rusia', unit: 'km2',
      fact: 'Rusia mide 17.098.246 km², el país más grande del mundo, repartido en once husos horarios.' } },
  { id: 'japan', km2: 377974.87, mi2: 145937, lat: 36.2048, lon: 138.2529, kind: 'country', src: 'https://www.japan.go.jp/japan/',
    en: { slug: 'how-big-is-japan', name: 'Japan', unit: 'mi2',
      fact: 'Japan covers 145,937 square miles (377,975 km²) spread over more than 14,000 islands.' } },
  { id: 'australia', km2: 7688287, mi2: 2968464, lat: -25.2744, lon: 133.7751, kind: 'country', src: 'https://ga.gov.au/scientific-topics/national-location-information/dimensions/area-of-australia-states-and-territories',
    en: { slug: 'how-big-is-australia', name: 'Australia', unit: 'mi2',
      fact: 'Australia covers 2,968,464 square miles (7,688,287 km²): the mainland plus its islands, without the external territories.' },
    es: { slug: 'cuanto-mide-australia', name: 'Australia', unit: 'km2',
      fact: 'Australia mide 7.688.287 km² sumando el continente y sus islas, sin los territorios exteriores.' } },
  { id: 'monaco', km2: 2.08, acres: 514, lat: 43.7384, lon: 7.4246, kind: 'country', src: 'https://www.imsee.mc/Publications/Monaco-en-chiffres-edition-2025',
    en: { slug: 'how-big-is-monaco', name: 'Monaco', unit: 'acre',
      fact: 'Monaco covers 208 hectares (514 acres) since Mareterra, the district reclaimed from the sea, opened in December 2024; before that it was 202.' },
    es: { slug: 'cuanto-mide-monaco', name: 'Mónaco', unit: 'ha',
      fact: 'Mónaco mide 208 hectáreas desde que en diciembre de 2024 abrió Mareterra, el barrio ganado al mar; antes eran 202.' } },
  { id: 'lake-michigan', km2: 57800, mi2: 22300, lat: 44, lon: -87, kind: 'nature', src: 'https://www.epa.gov/greatlakes/physical-features-great-lakes',
    en: { slug: 'how-big-is-lake-michigan', name: 'Lake Michigan', unit: 'mi2',
      fact: 'Lake Michigan\'s surface covers 22,300 square miles (57,800 km²), and it is the only Great Lake entirely inside the United States.' } },
  { id: 'manhattan', km2: 58.68, mi2: 22.7, lat: 40.7831, lon: -73.9712, kind: 'city', src: 'https://en.wikipedia.org/wiki/Manhattan',
    en: { slug: 'how-big-is-manhattan', name: 'Manhattan', unit: 'mi2', over: 'london',
      fact: 'Manhattan\'s land covers 22.7 square miles (58.7 km²): about 13.4 miles long and 2.3 miles wide at its widest.' } },
  { id: 'grand-canyon', km2: 4931, mi2: 1904, lat: 36.0553, lon: -112.1219, kind: 'park', src: 'https://www.nps.gov/grca/learn/management/statistics.htm',
    en: { slug: 'how-big-is-the-grand-canyon', name: 'Grand Canyon National Park', short: 'the Grand Canyon', unit: 'mi2',
      fact: 'Grand Canyon National Park covers 1,218,375 acres (1,904 square miles); the canyon itself runs for 277 river miles.' } },
  { id: 'singapore', km2: 745.1, mi2: 287.7, lat: 1.3521, lon: 103.8198, kind: 'country', src: 'https://www.singstat.gov.sg/find-data/explore-data-themes/society/environment/latest-news-data',
    en: { slug: 'how-big-is-singapore', name: 'Singapore', unit: 'mi2',
      fact: 'Singapore covers 287.7 square miles (745.1 km²) as of June 2026, and it keeps growing: the often-quoted 735 km² is out of date because land is still being reclaimed from the sea.' } },
  { id: 'new-york-city', km2: 778.18, mi2: 300.5, lat: 40.7128, lon: -74.006, kind: 'city', src: 'https://en.wikipedia.org/wiki/New_York_City',
    en: { slug: 'how-big-is-new-york-city', name: 'New York City', unit: 'mi2', over: 'london',
      fact: 'New York City\'s five boroughs cover 300.5 square miles of land (778 km²); counting the water inside the city limits, 472.4.' } },
  { id: 'ireland', km2: 84421, mi2: 32595, lat: 53.4129, lon: -8.2439, kind: 'country', src: 'https://en.wikipedia.org/wiki/Ireland',
    en: { slug: 'how-big-is-ireland', name: 'Ireland', unit: 'mi2',
      fact: 'The island of Ireland covers 32,595 square miles (84,421 km²); the Republic of Ireland alone, 27,133 (70,273 km²).' } },
  { id: 'iceland', km2: 103000, mi2: 39770, lat: 64.9631, lon: -19.0208, kind: 'country', src: 'https://px.hagstofa.is/pxen/sq/ef99292e-610e-4519-a4cc-2e5be0228601', polar: true,
    en: { slug: 'how-big-is-iceland', name: 'Iceland', unit: 'mi2',
      fact: 'Iceland covers about 39,770 square miles (103,000 km²), roughly a tenth of it under glaciers.' } },
  { id: 'los-angeles', km2: 1214.9, mi2: 469.1, lat: 34.0522, lon: -118.2437, kind: 'city', src: 'https://en.wikipedia.org/wiki/Los_Angeles',
    en: { slug: 'how-big-is-los-angeles', name: 'Los Angeles', unit: 'mi2',
      fact: 'The City of Los Angeles covers 469.1 square miles of land (1,214.9 km²), or 498.3 counting its water.' } },
  { id: 'vatican', km2: 0.44, acres: 109, lat: 41.9029, lon: 12.4534, kind: 'country', src: 'https://en.wikipedia.org/wiki/Geography_of_Vatican_City',
    en: { slug: 'how-big-is-vatican-city', name: 'Vatican City', unit: 'acre',
      fact: 'Vatican City covers 44 hectares (109 acres), the smallest country in the world; some atlases give 49 hectares.' },
    es: { slug: 'cuanto-mide-el-vaticano', name: 'la Ciudad del Vaticano', unit: 'ha',
      fact: 'La Ciudad del Vaticano mide 44 hectáreas, el país más pequeño del mundo; algunos atlas le dan 49.' } },
  { id: 'florida', km2: 170312, mi2: 65758, lat: 28.4574, lon: -82.4091, kind: 'state', src: 'https://www.census.gov/geographies/reference-files/2010/geo/state-area.html',
    en: { slug: 'how-big-is-florida', name: 'Florida', unit: 'mi2',
      fact: 'Florida covers 65,758 square miles including its water (53,625 of land).' } },
  { id: 'sahara', km2: 8600000, lat: 23.4162, lon: 25.6628, kind: 'nature', approx: true, src: 'https://www.britannica.com/place/Sahara-desert-Africa',
    en: { slug: 'how-big-is-the-sahara-desert', name: 'the Sahara', unit: 'mi2',
      fact: 'The Sahara covers about 3.3 million square miles (8.6 million km²) by Britannica\'s count; other definitions stretch it to 9.4 million km².' } },
  { id: 'new-zealand', km2: 268021, mi2: 103500, lat: -40.9006, lon: 174.886, kind: 'country', src: 'https://en.wikipedia.org/wiki/Geography_of_New_Zealand',
    en: { slug: 'how-big-is-new-zealand', name: 'New Zealand', unit: 'mi2',
      fact: 'New Zealand covers about 103,500 square miles (268,021 km²) across two main islands and hundreds of smaller ones.' } },
  { id: 'spain', km2: 506050, lat: 40.4637, lon: -3.7492, kind: 'country', src: 'https://www.ine.es/prodyser/espa_cifras/21_ANEXO.pdf',
    es: { slug: 'cuanto-mide-espana', name: 'España', unit: 'km2', over: 'texas',
      fact: 'España mide 506.050 km² sumando la península, Baleares, Canarias, Ceuta y Melilla, según el INE.' } },
  { id: 'madrid', km2: 604.45, lat: 40.4169, lon: -3.7033, kind: 'city', src: 'https://es.wikipedia.org/wiki/Madrid',
    es: { slug: 'cuanto-mide-madrid', name: 'Madrid', unit: 'km2', over: 'paris',
      fact: 'El término municipal de Madrid mide 604,45 km², mucho más que la ciudad que uno imagina: dentro están el monte de El Pardo y la Casa de Campo.' } },
  { id: 'barcelona', km2: 101.37, lat: 41.3874, lon: 2.1686, kind: 'city', src: 'https://ajuntament.barcelona.cat/estadistica/angles/Anuaris/Anuari/Anuari2022.pdf',
    es: { slug: 'cuanto-mide-barcelona', name: 'Barcelona', unit: 'km2', over: 'madrid',
      fact: 'El término municipal de Barcelona mide 101,4 km², encajado entre el mar, la sierra de Collserola y los ríos Llobregat y Besòs.' } },
  { id: 'retiro', km2: 1.18, lat: 40.4153, lon: -3.6845, kind: 'park', src: 'https://www.madrid.es/UnidadWeb/Contenidos/Publicaciones/TemaMedioAmbiente/Memoria2013/Ficheros/04ZonasVerdes.pdf',
    es: { slug: 'cuanto-mide-el-retiro', name: 'el Parque del Retiro', short: 'el Retiro', unit: 'ha', over: 'barcelona',
      fact: 'El Parque del Retiro ocupa 118 hectáreas según el Ayuntamiento de Madrid; otras fuentes dan 125 o más, según por dónde se trace el perímetro.' } },
  { id: 'tenerife', km2: 2034.38, lat: 28.2916, lon: -16.6291, kind: 'island', src: 'https://agenergia.iter.es/wp-content/uploads/2018/05/1235062756_Canarias_en_cifras07_08.pdf',
    es: { slug: 'cuanto-mide-tenerife', name: 'Tenerife', unit: 'km2',
      fact: 'Tenerife mide 2.034 km², la mayor isla de Canarias.' } },
  { id: 'gran-canaria', km2: 1560.1, lat: 27.9202, lon: -15.5474, kind: 'island', src: 'https://agenergia.iter.es/wp-content/uploads/2018/05/1235062756_Canarias_en_cifras07_08.pdf',
    es: { slug: 'cuanto-mide-gran-canaria', name: 'Gran Canaria', unit: 'km2',
      fact: 'Gran Canaria mide 1.560 km², la tercera isla más grande de Canarias, después de Tenerife y Fuerteventura.' } },
  { id: 'mallorca', km2: 3620.42, lat: 39.6953, lon: 3.0176, kind: 'island', src: 'https://www.caib.es/ibfiles//content/publicaciones/source/les_balears_catala_angl_2005.pdf',
    es: { slug: 'cuanto-mide-mallorca', name: 'Mallorca', unit: 'km2',
      fact: 'Mallorca mide 3.620 km², la mayor isla de España.' } },
  { id: 'andorra', km2: 468, lat: 42.5063, lon: 1.5218, kind: 'country', src: 'https://creand.ad/en/private-banking/why-andorra/a-calm-and-stable-country/',
    es: { slug: 'cuanto-mide-andorra', name: 'Andorra', unit: 'km2',
      fact: 'Andorra mide 468 km², según su Departamento de Estadística.' } },
  // ---- batch 2 (2026-12-12): EN only, picked by US demand in Semrush on
  // 2026-12-14 with KD ≤ 45 (how big is iran 8.100/mo, puerto rico and
  // antarctica 4.400, the united states 3.600, england / hawaii / venezuela
  // 2.900, california / china / africa 2.400, canada / cuba / lake tahoe 1.900,
  // taiwan / india / europe / brazil / germany / tokyo / washington dc 1.600).
  // Left out for KD > 45: Israel, the UK, Gaza, Jamaica, Ukraine. Areas checked
  // on 2026-12-14 against the linked source; Hawaii and Puerto Rico draw the
  // LAND area, because a third or more of their official total is sea.
  { id: 'iran', km2: 1648195, mi2: 636372, lat: 32.4279, lon: 53.688, kind: 'country', src: 'https://en.wikipedia.org/wiki/List_of_countries_and_dependencies_by_area',
    en: { slug: 'how-big-is-iran', name: 'Iran', unit: 'mi2',
      fact: 'Iran covers 636,372 square miles (1,648,195 km²) by its government\'s figure, more than twice the size of Texas; the UN\'s yearbook lists a slightly smaller 1,630,848 km².' } },
  { id: 'puerto-rico', km2: 8868, mi2: 3424, lat: 18.2208, lon: -66.5901, kind: 'island', src: 'https://www.census.gov/geographies/reference-files/2010/geo/state-area.html',
    en: { slug: 'how-big-is-puerto-rico', name: 'Puerto Rico', unit: 'mi2',
      fact: 'Puerto Rico has 3,424 square miles of land (8,868 km²), by the Census Bureau\'s count. Its official total of 5,325 square miles includes 1,901 of coastal and territorial water.' } },
  { id: 'antarctica', km2: 13942065, lat: -75, lon: 0, kind: 'continent', approx: true, polar: true, noReal: true, src: 'https://www.bas.ac.uk/wp-content/uploads/2026/05/Antarctic-factsheet_A4_Feb26-1.pdf',
    en: { slug: 'how-big-is-antarctica', name: 'Antarctica', unit: 'mi2',
      fact: 'Antarctica covers about 5.4 million square miles (13.9 million km²) counting its ice shelves and islands, according to the British Antarctic Survey; less than half of one percent of it is free of ice.' } },
  { id: 'united-states', km2: 9833517, mi2: 3796742, lat: 39.8283, lon: -98.5795, kind: 'country', src: 'https://www.census.gov/geographies/reference-files/2010/geo/state-area.html',
    en: { slug: 'how-big-is-the-united-states', name: 'the United States', unit: 'mi2', over: 'london',
      fact: 'The United States covers 3,796,742 square miles (9,833,517 km²): the 50 states and the District of Columbia with their water, by the Census Bureau\'s count; 3,531,905 of that is land.' } },
  { id: 'england', km2: 132932, mi2: 51325, lat: 52.3555, lon: -1.1743, kind: 'country', src: 'https://geoportal.statistics.gov.uk/datasets/ons::standard-area-measurements-for-administrative-areas-december-2023-in-the-uk/about',
    en: { slug: 'how-big-is-england', name: 'England', unit: 'mi2',
      fact: 'England covers 51,325 square miles (132,932 km²) measured to the low-water mark, by the Office for National Statistics\' standard area figures: a little over half of the United Kingdom.' } },
  { id: 'hawaii', km2: 16635, mi2: 6423, lat: 20.7, lon: -157.5, kind: 'state', src: 'https://www.census.gov/geographies/reference-files/2010/geo/state-area.html',
    en: { slug: 'how-big-is-hawaii', name: 'Hawaii', unit: 'mi2',
      fact: 'Hawaii\'s islands add up to 6,423 square miles of land (16,635 km²) by the Census Bureau\'s count. The state\'s official total, 10,932 square miles, includes 4,509 of water, nearly all of it ocean.' } },
  { id: 'venezuela', km2: 916445, mi2: 353841, lat: 6.4238, lon: -66.5897, kind: 'country', src: 'https://www.fao.org/4/j5484s/j5484s06.htm',
    en: { slug: 'how-big-is-venezuela', name: 'Venezuela', unit: 'mi2',
      fact: 'Venezuela covers 353,841 square miles (916,445 km²) by its own national figure; the World Bank lists a slightly smaller 912,050 km².' } },
  { id: 'california', km2: 423967, mi2: 163695, lat: 36.7783, lon: -119.4179, kind: 'state', src: 'https://www.census.gov/geographies/reference-files/2010/geo/state-area.html',
    en: { slug: 'how-big-is-california', name: 'California', unit: 'mi2',
      fact: 'California covers 163,695 square miles including its water (155,779 of land), the third-largest US state after Alaska and Texas.' } },
  { id: 'china', km2: 9600000, lat: 35.8617, lon: 104.1954, kind: 'country', approx: true, src: 'http://english.scio.gov.cn/chinafacts/2017-04/17/content_40632828.htm',
    en: { slug: 'how-big-is-china', name: 'China', unit: 'mi2',
      fact: 'China covers about 3.7 million square miles (9.6 million km²) by its government\'s round figure, close to the size of the United States; which of the two is bigger depends on how coastal waters are counted.' } },
  { id: 'africa', km2: 30244050, lat: 2, lon: 20, kind: 'continent', approx: true, src: 'https://www.encyclopedia.com/reference/encyclopedias-almanacs-transcripts-and-maps/africa',
    en: { slug: 'how-big-is-africa', name: 'Africa', unit: 'mi2',
      fact: 'Africa covers about 11.7 million square miles (30.2 million km²) with its islands, by the Columbia Encyclopedia\'s count: about a fifth of the land on Earth and more than three times the United States.' } },
  { id: 'canada', km2: 9984670, mi2: 3855103, lat: 56.1304, lon: -106.3468, kind: 'country', polar: true, src: 'https://www.canada.ca/en/environment-climate-change/services/environmental-indicators/conserved-areas.html',
    en: { slug: 'how-big-is-canada', name: 'Canada', unit: 'mi2', over: 'london',
      fact: 'Canada covers 3,855,103 square miles (9,984,670 km²) counting its lakes and rivers, the second-largest country on Earth after Russia.' } },
  { id: 'cuba', km2: 109884, mi2: 42426, lat: 21.5218, lon: -77.7812, kind: 'country', src: 'https://www.onei.gob.cu/',
    en: { slug: 'how-big-is-cuba', name: 'Cuba', unit: 'mi2',
      fact: 'Cuba covers 42,426 square miles (109,884 km²) by its statistics office\'s count: the main island, the Isla de la Juventud and the surrounding cays.' } },
  { id: 'lake-tahoe', km2: 495, mi2: 191, lat: 39.0968, lon: -120.0324, kind: 'nature', approx: true, src: 'https://tahoe.ucdavis.edu/tahoe-facts-and-trivia',
    en: { slug: 'how-big-is-lake-tahoe', name: 'Lake Tahoe', unit: 'mi2',
      fact: 'Lake Tahoe\'s surface covers about 191 square miles (495 km²), split between California and Nevada; some agencies round it to 192.' } },
  { id: 'taiwan', km2: 36197, mi2: 13976, lat: 23.6978, lon: 120.9605, kind: 'island', src: 'https://www.taiwan.gov.tw/about.php',
    en: { slug: 'how-big-is-taiwan', name: 'Taiwan', unit: 'mi2',
      fact: 'Taiwan and its outlying islands cover around 13,976 square miles (36,197 km²) by the government\'s figure, about the size of the Netherlands.' } },
  { id: 'india', km2: 3287263, mi2: 1269219, lat: 20.5937, lon: 78.9629, kind: 'country', src: 'https://unstats.un.org/unsd/demographic-social/products/dyb/documents/dyb2022/table03.pdf',
    en: { slug: 'how-big-is-india', name: 'India', unit: 'mi2',
      fact: 'India covers 1,269,219 square miles (3,287,263 km²) in the UN\'s yearbook, the seventh-largest country on Earth.' } },
  { id: 'europe', km2: 10360000, lat: 54.526, lon: 15.2551, kind: 'continent', approx: true, src: 'https://www.encyclopedia.com/reference/encyclopedias-almanacs-transcripts-and-maps/europe',
    en: { slug: 'how-big-is-europe', name: 'Europe', unit: 'mi2',
      fact: 'Europe covers about 4 million square miles (10.4 million km²) counting its islands, though the figure depends on where the line with Asia is drawn: other counts give 10.2 million km².' } },
  { id: 'brazil', km2: 8509360.85, mi2: 3285482, lat: -14.235, lon: -51.9253, kind: 'country', src: 'https://www.ibge.gov.br/geociencias/organizacao-do-territorio/estrutura-territorial/15761-areas-dos-municipios.html',
    en: { slug: 'how-big-is-brazil', name: 'Brazil', unit: 'mi2',
      fact: 'Brazil covers 3,285,482 square miles (8,509,361 km²) in the 2025 figure of IBGE, its statistics office, which recalculates the area every year: the fifth-largest country on Earth.' } },
  { id: 'germany', km2: 357684, mi2: 138103, lat: 51.1657, lon: 10.4515, kind: 'country', src: 'https://www.statistikportal.de/de/bevoelkerung/flaeche-und-bevoelkerung',
    en: { slug: 'how-big-is-germany', name: 'Germany', unit: 'mi2',
      fact: 'Germany covers 138,103 square miles (357,684 km²) by the count of its statistical offices, just over half the size of Texas.' } },
  { id: 'tokyo', km2: 2199.94, mi2: 849.4, lat: 35.7, lon: 139.45, kind: 'city', src: 'https://www.english.metro.tokyo.lg.jp/w/000-101-007591',
    en: { slug: 'how-big-is-tokyo', name: 'Tokyo', unit: 'mi2',
      fact: 'Tokyo Metropolis covers 849.4 square miles (2,199.94 km²) as of July 2025, but that takes in mountains and far-off Pacific islands; the 23 central wards, the Tokyo most people picture, cover about 242 (628 km²).' } },
  { id: 'washington-dc', km2: 177, mi2: 68, lat: 38.9072, lon: -77.0369, kind: 'city', src: 'https://www.census.gov/geographies/reference-files/2010/geo/state-area.html',
    en: { slug: 'how-big-is-washington-dc', name: 'Washington, D.C.', unit: 'mi2',
      fact: 'Washington, D.C. covers 68 square miles (177 km²) including the Potomac and Anacostia waters inside its limits, and 61 of them are land.' } },
];

// Reference areas for the comparisons on the place pages (and, the big ones,
// for the ladder). Sources checked 2026-12-02: ONS SAM (England 132.932 km²,
// Wales 21.218), ONS/UNSD (UK 244.376), INSEE cadastral area (mainland France
// 543.940), Destatis (Germany 357.683), Istat (Italy 302.068), DGT (Portugal
// 92.225), INEGI (Mexico 1.964.375), UNSD (Argentina 2.780.400), US Census
// (United States 9.833.517). England, Germany (357.684 since the check of
// 2026-12-14, statistikportal.de) and the United States have their own English
// page since batch 2, so here they keep only the Spanish name.
const PLACE_REFS = [
  { km2: 105.4, en: 'Paris', es: 'París' },
  { km2: 380, en: 'the Isle of Wight', es: 'la isla de Wight' },
  { km2: 1572, en: 'Greater London', es: 'el Gran Londres' },
  { km2: 2586, en: 'Luxembourg', es: 'Luxemburgo' },
  { km2: 8028, es: 'la Comunidad de Madrid' },
  { km2: 21218, en: 'Wales', es: 'Gales' },
  { km2: 92225, en: 'Portugal', es: 'Portugal' },
  { km2: 132932, es: 'Inglaterra' },
  { km2: 244376, en: 'the United Kingdom', es: 'el Reino Unido' },
  { km2: 302068, en: 'Italy', es: 'Italia' },
  { km2: 357684, es: 'Alemania' },
  { km2: 543940, en: 'mainland France', es: 'la Francia metropolitana' },
  { km2: 1964375, en: 'Mexico', es: 'México' },
  { km2: 2780400, en: 'Argentina', es: 'Argentina' },
  { km2: 9833517, es: 'Estados Unidos' },
];

function placesFor(lang) {
  return PLACES.filter(p => p[lang]);
}

function placePath(place, lang) {
  return (lang === 'es' ? '/' : '/en/') + place[lang].slug + '/';
}

const PLACES_HUB = {
  es: { path: '/tamano-real-de-los-paises/', slug: 'tamano-real-de-los-paises', label: 'El tamaño real de los países' },
  en: { path: '/en/true-size-of-countries/', slug: 'true-size-of-countries', label: 'True size of countries' },
};

function capFirst(s) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// Big figures read better in words: 2,123,562 → "2.1 million".
function bigNum(v, lang, digits = 0) {
  if (v >= 1e6) {
    const m = v / 1e6;
    // «4 million», not «4.0 million», when the figure is round to one decimal.
    const d = m < 100 && Math.round(m * 10) % 10 !== 0 ? 1 : 0;
    return lang === 'es' ? `${fmt(m, d, 'es')} millones` : `${fmt(m, d, 'en')} million`;
  }
  return fmt(v, digits, lang);
}

// The area in the page's own unit: [amount for the tool, text for the copy].
function placeAmount(place, lang) {
  const unit = place[lang].unit;
  const km2 = place.km2;
  const sig3 = v => Number(v.toPrecision(3));
  if (unit === 'acre') {
    const ac = km2 * 1e6 / ACRE_M2;
    const v = place.acres || (ac < 1000 ? Math.round(ac) : Math.round(ac / 100) * 100);
    return [v, `${place.approx ? 'about ' : ''}${fmt(v, 0, 'en')} acres`, 'acres'];
  }
  if (unit === 'mi2') {
    const mi = place.mi2 || km2 / SQMI_KM2;
    const v = place.mi2 || (place.approx ? sig3(mi) : (mi < 100 ? Number(mi.toFixed(1)) : Math.round(mi)));
    const t = mi >= 1e6 ? bigNum(v, 'en') : fmt(v, Number.isInteger(v) ? 0 : 1, 'en');
    return [v, `${place.approx ? 'about ' : ''}${t} square miles`, 'square miles'];
  }
  if (unit === 'ha') {
    const v = Math.round(km2 * 100);
    return [v, `${fmt(v, 0, lang)} ${lang === 'es' ? 'hectáreas' : 'hectares'}`, lang === 'es' ? 'hectáreas' : 'hectares'];
  }
  const v = place.approx ? sig3(km2) : (km2 < 1000 ? Number(km2.toFixed(km2 < 100 ? 2 : 1)) : Math.round(km2));
  const t = km2 >= 1e6 ? bigNum(v, lang) + ' de km²' : `${fmt(v, km2 < 100 ? 2 : km2 < 1000 ? 1 : 0, lang)} km²`;
  const approx = place.approx ? (lang === 'es' ? 'unos ' : 'about ') : '';
  return [v, approx + (lang === 'es' ? t : t.replace(' de km²', ' km²')), 'km²'];
}

// Up to four comparisons with other places and reference areas: two bigger,
// two smaller, as close to ×3 and ×1/3 as the pool allows.
function placeComparisons(place, lang) {
  const pool = placesFor(lang).filter(p => p !== place)
    .map(p => ({ km2: p.km2, name: p[lang].short || p[lang].name, href: placePath(p, lang) }))
    .concat(PLACE_REFS.filter(r => r[lang]).map(r => ({ km2: r.km2, name: r[lang] })));
  const withRatio = pool.map(o => ({ ...o, r: place.km2 / o.km2 })).filter(o => o.r >= 1 / 60 && o.r <= 60 && Math.abs(Math.log10(o.r)) > 0.04);
  const bigger = withRatio.filter(o => o.r < 1).sort((a, b) => Math.abs(Math.log10(a.r) + 0.5) - Math.abs(Math.log10(b.r) + 0.5)).slice(0, 2);
  const smaller = withRatio.filter(o => o.r > 1).sort((a, b) => Math.abs(Math.log10(a.r) - 0.5) - Math.abs(Math.log10(b.r) - 0.5)).slice(0, 2);
  const subject = capFirst(place[lang].short || place[lang].name);
  return smaller.concat(bigger).map(o => {
    const link = o.href ? `<a href="${o.href}">${o.name}</a>` : o.name;
    let rel;
    if (o.r >= 1) {
      const x = o.r < 10 ? fmt(o.r, 1, lang) : fmt(Math.round(o.r), 0, lang);
      rel = lang === 'es' ? `${x} veces ${link}` : `${x} times ${link}`;
    } else if (o.r >= 0.1) {
      rel = lang === 'es' ? `el ${fmt(Math.round(o.r * 100), 0, 'es')} % de ${link}` : `${Math.round(o.r * 100)}% of ${link}`;
    } else {
      rel = lang === 'es' ? `${fmt(Math.round(1 / o.r), 0, 'es')} veces más pequeño que ${link}` : `1/${Math.round(1 / o.r)} of ${link}`;
    }
    const verb = lang === 'es' ? (o.r < 0.1 ? 'es' : 'es') : 'is';
    return `        <li>${escapeHtml(subject)} ${verb} ${rel} (${fmt(Math.round(o.km2), 0, lang)} km²).</li>`;
  });
}

function placeOver(place, lang) {
  const want = place[lang].over || (lang === 'es' ? 'madrid' : 'nyc');
  return PLACE_CITIES[lang].find(c => c.id === want) || PLACE_EXTRA_OVER[want] || PLACE_CITIES[lang].find(c => c.id === want);
}

function placeToolUrl(place, lang, lat, lon) {
  const [amount] = placeAmount(place, lang);
  const unit = place[lang].unit;
  const home = homePath(lang);
  const z = zoomForHaAt(place.km2 * 100, lat);
  const q = unit === 'ha' ? `ha=${amount}` : `a=${amount}&amp;u=${unit}`;
  return `${home}?${q}&amp;lat=${lat}&amp;lon=${lon}&amp;z=${z}`;
}

// English ladder: American football fields, sourced references, then square
// miles and acres. Spanish uses the standard hectare ladder.
function placeLadderEn(place) {
  const ha = place.km2 * 100;
  const m2 = place.km2 * 1e6;
  const fields = m2 / (US_FIELD_FT2 * FT2_M2);
  const fieldsText = fields < 10 ? fmt(fields, 1, 'en') : fields >= 1e6 ? bigNum(fields, 'en') : fmt(Math.round(fields), 0, 'en');
  const squares = Math.min(40, Math.floor(fields));
  const pict = fields >= 1 ? `<span class="pict" aria-hidden="true">${'<i></i>'.repeat(squares)}</span>` : '';
  const rungs = [`      <a class="rung" href="/en/how-big-is-a-football-field/"><span class="ic">${ICONS.field}</span><span class="t"><span class="n">${fieldsText} American football fields</span><span class="d">360 × 160 ft each, end zones included</span>${pict}</span><span class="go">›</span></a>`];
  LADDER_REFS.en
    .filter(r => !r.only || (ha >= Math.min(r.only[0], 1) && ha <= r.only[1]))
    .map(r => ({ r, ratio: ha / r.ha }))
    .filter(x => x.ratio >= 0.08 && x.ratio <= 400)
    .sort((a, b) => Math.abs(Math.log10(a.ratio) - 0.7) - Math.abs(Math.log10(b.ratio) - 0.7))
    .slice(0, 3)
    .sort((a, b) => a.r.ha - b.r.ha)
    .forEach(({ r, ratio }) => {
      const pct = fmt(Math.round(ratio * 100), 0, 'en');
      const label = ratio >= 1.5 ? `${ratio < 10 ? fmt(ratio, 1, 'en') : fmt(Math.round(ratio), 0, 'en')} ${r.many}`
        : ratio >= 0.95 ? (r.about || UI.en.ladderAbout(r.one))
        : (r.pct ? r.pct(pct) : UI.en.ladderPct(pct, r.one));
      rungs.push(`      <div class="rung"><span class="ic">${ICONS[r.icon]}</span><span class="t"><span class="n">${escapeHtml(label)}</span><span class="d">${escapeHtml(r.d)}</span></span></div>`);
    });
  const mi = place.mi2 || place.km2 / SQMI_KM2;
  const ac = place.acres || m2 / ACRE_M2;
  const miText = mi >= 1e6 ? bigNum(mi, 'en') : fmt(mi, mi < 10 ? 2 : mi < 100 ? 1 : 0, 'en');
  const acText = ac >= 1e6 ? bigNum(ac, 'en') : fmt(Math.round(ac), 0, 'en');
  rungs.push(`      <a class="rung" href="${converterPath('en')}?a=${Number(place.km2.toPrecision(6))}&amp;u=km2"><span class="ic">${ICONS.grid}</span><span class="t"><span class="n">${miText} sq mi</span><span class="d">${acText} acres · ${place.km2 >= 1e6 ? bigNum(place.km2, 'en') : fmt(place.km2, place.km2 < 10 ? 2 : place.km2 < 1000 ? 1 : 0, 'en')} km²</span></span><span class="go">›</span></a>`);
  return `      <h2 class="eyebrow">${escapeHtml(capFirst(place.en.short || place.en.name))} in familiar things</h2>
      <div class="ladder">
${rungs.join('\n')}
      </div>`;
}

function placeRelatedHtml(place, lang) {
  const hub = PLACES_HUB[lang];
  return [`        <li><a href="${hub.path}">${escapeHtml(hub.label)}</a></li>`]
    .concat(placesFor(lang).filter(p => p !== place)
      .map(p => `        <li><a href="${placePath(p, lang)}">${escapeHtml(capFirst(p[lang].short || p[lang].name))}</a></li>`))
    .join('\n');
}

function placePage(place, lang) {
  const L = place[lang];
  const es = lang === 'es';
  const name = L.name;
  const Name = capFirst(name);
  const short = L.short || name;
  const [amount, amountText] = placeAmount(place, lang);
  const ha = place.km2 * 100;
  const over = placeOver(place, lang);
  const zoom = zoomForHaAt(ha, over.lat);
  const radiusKm = Math.sqrt(place.km2 / Math.PI);
  const sideKm = Math.sqrt(place.km2);
  const lenText = km => es
    ? (km >= 1 ? `${fmt(km, km < 10 ? 1 : 0, 'es')} km` : `${fmt(Math.round(km * 1000), 0, 'es')} metros`)
    : (km >= 1.609 ? `${fmt(km / 1.609344, km < 16 ? 1 : 0, 'en')} miles (${fmt(km, km < 10 ? 1 : 0, 'en')} km)` : `${fmt(Math.round(km * 3280.84), 0, 'en')} feet (${fmt(Math.round(km * 1000), 0, 'en')} m)`);
  const kmText = place.km2 >= 1e6 ? (es ? `${bigNum(place.km2, 'es')} de km²` : `${bigNum(place.km2, 'en')} km²`)
    : `${fmt(place.km2, place.km2 < 10 ? 2 : place.km2 < 1000 ? 1 : 0, lang)} km²`;
  const others = PLACE_CITIES[lang].filter(c => Math.abs(c.lat - over.lat) > 0.01)
    .map(c => `<a href="${placeToolUrl(place, lang, c.lat, c.lon)}">${c.name}</a>`);
  const realHere = place.noReal ? '' : `<a href="${placeToolUrl(place, lang, place.lat, place.lon)}">${es ? 'en su sitio real' : 'where it really is'}</a>`;
  const orList = (items, or) => items.length > 1 ? `${items.slice(0, -1).join(', ')} ${or} ${items[items.length - 1]}` : items.join('');
  const comparisons = placeComparisons(place, lang);
  const fieldsSoccer = place.km2 * 1e6 / FOOTBALL_FIELD_M2;
  const fieldsUs = place.km2 * 1e6 / (US_FIELD_FT2 * FT2_M2);
  const num = v => v >= 1e6 ? bigNum(v, lang) : fmt(Math.round(v), 0, lang);
  const numOf = (v, noun) => es && v >= 1e6 ? `${bigNum(v, 'es')} de ${noun}` : `${num(v)} ${noun}`;
  const hub = PLACES_HUB[lang];
  const polarEs = place.polar ? `
      <p>
        Fíjate en una cosa al arrastrarlo. Los mapas como este estiran todo lo que está cerca de los
        polos, así que en ellos ${name} parece mucho mayor de lo que es. El círculo, en cambio, está
        dibujado sobre la esfera real: si lo llevas hacia el ecuador verás cómo encoge en pantalla,
        aunque su superficie no cambia. Es el mismo efecto que explica
        <a href="${hub.path}">el tamaño real de los países</a>.
      </p>` : '';
  const polarEn = place.polar ? `
      <p>
        Notice one thing as you drag it. Maps like this one stretch everything near the poles, so
        ${name} looks far bigger on them than it is. The circle, though, is drawn on the real globe:
        drag it towards the equator and watch it shrink on screen, while its area stays the same.
        It is the same effect behind <a href="${hub.path}">the true size of countries</a>.
      </p>` : '';
  const intro = es ? `      <p>
        <b>${capFirst(L.fact)}</b> Para que te hagas una idea, el mapa de arriba dibuja un círculo con
        esa misma superficie sobre ${over.name}. Arrástralo hasta tu ciudad, o míralo sobre
        ${realHere ? `${others.join(', ')} o ${realHere}` : orList(others, 'o')}.
      </p>${polarEs}

      <h2>${escapeHtml(capFirst(short))} en otras unidades</h2>
      <table class="equiv-table">
        <thead><tr><th>${escapeHtml(Name)} mide</th><th>Unidad</th></tr></thead>
        <tbody>
          <tr><td><b>${kmText}</b></td><td>kilómetros cuadrados</td></tr>
          <tr><td><b>${num(ha)}</b></td><td><a href="/">hectáreas</a></td></tr>
          <tr><td><b>${num(fieldsSoccer)}</b></td><td><a href="/hectarea-campo-de-futbol/">campos de fútbol</a> (105 × 68 m)</td></tr>
          <tr><td><b>${num(place.km2 * 1e6 / ACRE_M2)}</b></td><td><a href="/cuanto-es-un-acre/">acres</a></td></tr>
          <tr><td><b>${lenText(sideKm)}</b></td><td>de lado, como un cuadrado</td></tr>
          <tr><td><b>${lenText(radiusKm)}</b></td><td>de radio, como un círculo</td></tr>
        </tbody>
      </table>

      <h2>Comparación con otros lugares</h2>
      <ul class="examples-list">
${comparisons.join('\n')}
      </ul>
      <p>
        Fuente de la superficie: <a href="${place.src}" rel="noopener">${new URL(place.src).hostname.replace(/^www\./, '')}</a>.
        Más lugares dibujados a escala en <a href="${hub.path}">el tamaño real de los países</a>; para
        medir una finca o un barrio, <a href="${measurePath('es')}">dibújalo tú en el mapa</a>.
      </p>` : `      <p>
        <b>${capFirst(L.fact)}</b> To picture it, the map above draws a circle of exactly that area
        over ${over.name}. Drag it to your own city, or see it over ${realHere ? `${others.join(', ')} or ${realHere}` : orList(others, 'or')}.
      </p>${polarEn}

      <h2>${escapeHtml(Name)} in other units</h2>
      <table class="equiv-table">
        <thead><tr><th>${escapeHtml(Name)} is</th><th>Unit</th></tr></thead>
        <tbody>
          <tr><td><b>${(() => { const mi = place.mi2 || place.km2 / SQMI_KM2; return mi >= 1e6 ? bigNum(mi, 'en') : fmt(mi, mi < 10 ? 2 : mi < 100 ? 1 : 0, 'en'); })()}</b></td><td>square miles</td></tr>
          <tr><td><b>${kmText}</b></td><td>square kilometres</td></tr>
          <tr><td><b>${num(place.acres || place.km2 * 1e6 / ACRE_M2)}</b></td><td><a href="/en/how-big-is-an-acre/">acres</a></td></tr>
          <tr><td><b>${num(ha)}</b></td><td><a href="/en/1-hectare/">hectares</a></td></tr>
          <tr><td><b>${num(fieldsUs)}</b></td><td><a href="/en/how-big-is-a-football-field/">American football fields</a></td></tr>
          <tr><td><b>${lenText(sideKm)}</b></td><td>on each side, as a square</td></tr>
          <tr><td><b>${lenText(radiusKm)}</b></td><td>radius, as a circle</td></tr>
        </tbody>
      </table>

      <h2>${escapeHtml(Name)} compared with other places</h2>
      <ul class="examples-list">
${comparisons.join('\n')}
      </ul>
      <p>
        Source for the area: <a href="${place.src}" rel="noopener">${new URL(place.src).hostname.replace(/^www\./, '')}</a>.
        More places drawn to scale in <a href="${hub.path}">the true size of countries</a>; to measure a
        plot or a neighbourhood, <a href="${measurePath('en')}">draw it on the map yourself</a>.
      </p>`;
  const plainComparisons = comparisons.slice(0, 2).map(c => c.replace(/<[^>]+>/g, '').replace(/^\s+/, '').replace(/\.$/, ''));
  const faqs = es ? [
    { q: `¿Cuánto mide ${short}?`, a: `${capFirst(L.fact)}` },
    { q: `¿Cuántas hectáreas tiene ${short}?`, a: `${capFirst(short)} tiene ${numOf(ha, 'hectáreas')}, que son ${kmText} o unos ${numOf(fieldsSoccer, 'campos de fútbol')} de 105 × 68 metros.` },
    { q: `¿Cómo de grande es ${short} en comparación con otros sitios?`, a: plainComparisons.length ? `${plainComparisons.join('; ')}.` : `${Name} mide ${kmText}.` },
    { q: `¿Cómo veo ${short} sobre mi ciudad?`, a: `Arrastra el mapa de esta página hasta tu ciudad: el círculo tiene exactamente la superficie de ${name} y conserva su tamaño real allí donde lo pongas.` },
  ] : [
    { q: `How big is ${short}?`, a: `${capFirst(L.fact)}` },
    { q: L.unit === 'acre' ? `How many acres is ${name}?` : `How many square miles is ${name}?`, a: L.unit === 'acre'
      ? `${Name} is ${amountText}, which is ${kmText} or about ${num(fieldsUs)} American football fields.`
      : `${Name} is ${amountText} (${kmText}), or ${num(place.km2 * 1e6 / ACRE_M2)} acres.` },
    { q: `How big is ${name} compared with other places?`, a: plainComparisons.length ? `${plainComparisons.join('; ')}.` : `${Name} is ${kmText}.` },
    { q: `How do I see ${name} over my city?`, a: `Drag the map on this page to your city: the circle has exactly the area of ${name}, and it keeps its true size wherever you put it.` },
  ];
  const alternates = place.es && place.en ? { es: placePath(place, 'es'), en: placePath(place, 'en') } : null;
  const unitAmount = L.unit === 'ha' ? '' : ` var PRESET_UNIT = '${L.unit}'; var PRESET_AMOUNT = ${amount};`;
  return {
    key: `place-${place.id}`, lang, section: 'lugares', ha, unit: L.unit,
    landingPath: placePath(place, lang), slug: L.slug,
    alternates, otherLangHref: PLACES_HUB[es ? 'en' : 'es'].path,
    crumbParent: { name: hub.label, url: BASE_URL + hub.path },
    title: es
      ? `¿Cuánto mide ${short}? ${capFirst(amountText)}, a escala sobre tu ciudad | Hectareómetro`
      : `How big is ${short}? ${capFirst(amountText)}, drawn over your city | Hectareometer`,
    description: es
      ? `${capFirst(L.fact)} Compárala con tu ciudad: un círculo de la misma superficie, a escala sobre el mapa.`
      : `${capFirst(L.fact)} See ${name} drawn to scale over your own city, over ${over.name} or anywhere else.`,
    h1: es ? `${capFirst(short)} mide ${amountText}` : `${capFirst(short)} is ${amountText}`,
    h1Html: es ? `${escapeHtml(capFirst(short))} mide <span class="u">${escapeHtml(amountText)}</span>` : `${escapeHtml(capFirst(short))} is <span class="u">${escapeHtml(amountText)}</span>`,
    sub: es
      ? `Como un círculo, tendría ${lenText(radiusKm)} de radio. Arrastra el mapa hasta tu ciudad para verlo a escala.`
      : `Drawn as a circle it would have a radius of ${lenText(radiusKm)}. Drag the map to your city to see it to scale.`,
    intro, faqs,
    question: faqs[0].q, answer: faqs[0].a,
    linkLabel: capFirst(short),
    ladderOverride: es ? undefined : placeLadderEn(place),
    ladderName: capFirst(short),
    relatedHeading: es ? 'Más lugares dibujados a escala' : 'More places drawn to scale',
    relatedHtml: placeRelatedHtml(place, lang),
    ogSub: es ? `${kmText} · ${numOf(ha, 'hectáreas')} · a escala sobre ${over.name}` : `${kmText} · ${num(place.km2 * 1e6 / ACRE_M2)} acres · drawn over ${over.name}`,
    presetExtra: `${unitAmount} var PRESET_ZOOM = ${zoom}; var PRESET_LAT = ${over.lat}; var PRESET_LON = ${over.lon};`,
  };
}

// The hubs: «the true size of countries», the classic Mercator lesson told
// with our circle. Preset: Greenland's area drawn over Greenland, which looks
// as huge as Greenland on the map; drag it to Africa and it shrinks.
// Africa ≈ 30,37 million km² (https://en.wikipedia.org/wiki/Africa), 14 times
// Greenland.
function placesHubPage(lang) {
  const es = lang === 'es';
  const hub = PLACES_HUB[lang];
  const greenland = PLACES.find(p => p.id === 'greenland');
  const toolGreenlandAfrica = placeToolUrl(greenland, lang, 2, 20);
  const kindLabels = es
    ? { continent: 'Continentes', country: 'Países', state: 'Estados de EE. UU.', city: 'Ciudades', island: 'Islas', park: 'Parques', nature: 'Naturaleza', resort: 'Parques temáticos' }
    : { continent: 'Continents', country: 'Countries', state: 'US states', city: 'Cities', island: 'Islands', park: 'Parks', nature: 'Nature', resort: 'Theme parks' };
  const order = ['continent', 'country', 'state', 'island', 'city', 'nature', 'park', 'resort'];
  const groups = order.map(kind => {
    const list = placesFor(lang).filter(p => p.kind === kind).sort((a, b) => b.km2 - a.km2);
    if (!list.length) return '';
    const rows = list.map(p => {
      const [, amountText] = placeAmount(p, lang);
      return `          <tr><td><a href="${placePath(p, lang)}">${escapeHtml(capFirst(p[lang].short || p[lang].name))}</a></td><td>${escapeHtml(amountText)}</td><td><a href="${placeToolUrl(p, lang, PLACE_CITIES[lang][0].lat, PLACE_CITIES[lang][0].lon)}">${es ? 'sobre Madrid' : 'over New York'}</a></td></tr>`;
    }).join('\n');
    return `      <h2>${kindLabels[kind]}</h2>
      <table class="equiv-table">
        <thead><tr><th>${es ? 'Lugar' : 'Place'}</th><th>${es ? 'Superficie' : 'Area'}</th><th>${es ? 'Verlo' : 'See it'}</th></tr></thead>
        <tbody>
${rows}
        </tbody>
      </table>`;
  }).filter(Boolean).join('\n\n');
  const refRows = PLACE_REFS.filter(r => r[lang] && r.km2 >= 20000).sort((a, b) => b.km2 - a.km2).map(r => {
    const c = PLACE_CITIES[lang][0];
    const z = zoomForHaAt(r.km2 * 100, c.lat);
    const ha = Math.round(r.km2 * 100);
    return `          <tr><td>${escapeHtml(capFirst(r[lang]))}</td><td>${fmt(r.km2, 0, lang)} km²</td><td><a href="${homePath(lang)}?ha=${ha}&amp;lat=${c.lat}&amp;lon=${c.lon}&amp;z=${z}">${es ? 'sobre Madrid' : 'over New York'}</a></td></tr>`;
  }).join('\n');
  const intro = es ? `      <p>
        <b>Los mapas mienten sobre el tamaño de los países.</b> El mapa que usamos todos, el de
        Mercator, estira lo que está cerca de los polos: en él Groenlandia parece tan grande como
        África, cuando África es <b>14 veces mayor</b> (30,4 frente a 2,2 millones de km²). Aquí lo
        arreglamos con un círculo: cada lugar se dibuja con su superficie real sobre la esfera, y la
        conserva allí donde lo arrastres.
      </p>
      <p>
        El círculo de arriba tiene exactamente la superficie de <a href="${placePath(greenland, 'es')}">Groenlandia</a>
        y está sobre Groenlandia. Allí ya parece más pequeño que la isla, porque el mapa infla todavía
        más el norte de Groenlandia, cerca del polo. <b>Arrástralo hacia el ecuador</b> y verás cómo
        sigue encogiendo, o salta directamente a
        <a href="${toolGreenlandAfrica}">Groenlandia sobre África</a>. Cada lugar de la lista tiene su
        página con la cifra, su fuente y comparaciones, y puedes dibujarlo sobre tu ciudad.
      </p>

${groups}

      <h2>Más países para comparar</h2>
      <table class="equiv-table">
        <thead><tr><th>País</th><th>Superficie</th><th>Verlo</th></tr></thead>
        <tbody>
${refRows}
        </tbody>
      </table>
      <p>
        ¿Quieres comparar dos sitios cualesquiera? Escribe la superficie en el
        <a href="/">Hectareómetro</a>, en hectáreas o en km², y arrastra el círculo donde quieras.
      </p>` : `      <p>
        <b>Maps lie about the size of countries.</b> The map we all use, Mercator's, stretches
        everything near the poles: on it Greenland looks as big as
        <a href="${placePath(PLACES.find(p => p.id === 'africa'), 'en')}">Africa</a>, when Africa is
        <b>14 times bigger</b> (11.7 against 0.8 million square miles). Here we fix that with a
        circle: each place is drawn with its true area on the globe, and it keeps it wherever you drag it.
      </p>
      <p>
        The circle above has exactly the area of <a href="${placePath(greenland, 'en')}">Greenland</a> and
        sits over Greenland. Even there it looks smaller than the island, because the map inflates
        Greenland's far north, close to the pole, even more. <b>Drag it towards the equator</b> and
        watch it keep shrinking, or jump straight to
        <a href="${toolGreenlandAfrica}">Greenland over Africa</a>. Every place in the list has its own
        page with the figure, its source and comparisons, and you can draw it over your city.
      </p>

${groups}

      <h2>More countries to compare</h2>
      <table class="equiv-table">
        <thead><tr><th>Country</th><th>Area</th><th>See it</th></tr></thead>
        <tbody>
${refRows}
        </tbody>
      </table>
      <p>
        Want to compare any two places? Type the area into the <a href="/en/">Hectareometer</a>, in
        acres, square miles or km², and drag the circle wherever you like.
      </p>`;
  const faqs = es ? [
    { q: '¿Por qué los países parecen más grandes cerca de los polos?', a: 'Porque casi todos los mapas usan la proyección de Mercator, que estira los paralelos para conservar las formas y, a cambio, exagera la superficie cuanto más lejos del ecuador está un país. Groenlandia o Rusia parecen mucho mayores de lo que son.' },
    { q: '¿Cuánto mide de verdad Groenlandia?', a: 'Groenlandia mide 2.166.086 km². África mide unos 30,4 millones, así que es 14 veces mayor, aunque en el mapa de Mercator parezcan del mismo tamaño.' },
    { q: '¿El círculo conserva su tamaño al moverlo?', a: 'Sí. El círculo se dibuja sobre la esfera terrestre con la superficie exacta del lugar, así que mide lo mismo allí donde lo pongas, aunque en pantalla parezca mayor cerca de los polos.' },
    { q: '¿Cómo comparo el tamaño de dos países?', a: 'Abre la página de uno de ellos y arrastra el círculo hasta el otro, o escribe su superficie en km² en el Hectareómetro y muévelo donde quieras.' },
  ] : [
    { q: 'Why do countries near the poles look bigger on maps?', a: 'Because most maps use the Mercator projection, which stretches the map to keep shapes right and, in exchange, inflates areas the further a country is from the equator. Greenland and Russia look far bigger than they are.' },
    { q: 'How big is Greenland really?', a: 'Greenland covers 836,330 square miles (2,166,086 km²). Africa covers about 11.7 million square miles, so it is 14 times bigger, even though they look about the same size on a Mercator map.' },
    { q: 'Does the circle keep its size when I move it?', a: 'Yes. The circle is drawn on the globe with the exact area of the place, so it measures the same wherever you put it, even if it looks bigger on screen near the poles.' },
    { q: 'How do I compare the size of two countries?', a: 'Open the page of one of them and drag the circle over the other, or type its area into the Hectareometer in square miles or km² and move it wherever you like.' },
  ];
  const [amount] = placeAmount(greenland, lang);
  return {
    key: `places-hub`, lang, section: 'lugares', ha: greenland.km2 * 100, unit: greenland[lang].unit,
    landingPath: hub.path, slug: hub.slug,
    alternates: { es: PLACES_HUB.es.path, en: PLACES_HUB.en.path },
    title: es
      ? 'El tamaño real de los países: compáralos dibujados sobre tu ciudad | Hectareómetro'
      : 'True size of countries: compare them drawn over your own city | Hectareometer',
    description: es
      ? 'Los mapas exageran los países cercanos a los polos: Groenlandia parece tan grande como África, que es 14 veces mayor. Dibuja el tamaño real de países, islas, ciudades y parques sobre tu ciudad.'
      : 'Maps inflate countries near the poles: Greenland looks as big as Africa, which is 14 times bigger. Draw the true size of countries, states, cities and parks over your own city.',
    h1: es ? 'El tamaño real de los países, dibujado sobre tu ciudad' : 'The true size of countries, drawn over your city',
    sub: es
      ? 'Cada lugar con su superficie real, como un círculo que no se deforma. Arrástralo hacia el ecuador y mira cómo encoge Groenlandia.'
      : 'Every place with its true area, as a circle that never stretches. Drag it towards the equator and watch Greenland shrink.',
    intro, faqs,
    question: faqs[0].q, answer: faqs[0].a,
    linkLabel: hub.label,
    ladderOverride: '',
    relatedHeading: es ? 'Lugares dibujados a escala' : 'Places drawn to scale',
    relatedHtml: placesFor(lang).map(p => `        <li><a href="${placePath(p, lang)}">${escapeHtml(capFirst(p[lang].short || p[lang].name))}</a></li>`).join('\n'),
    ogSub: es ? 'Groenlandia sobre Groenlandia: arrástrala al ecuador y encoge' : 'Greenland over Greenland: drag it to the equator and it shrinks',
    presetExtra: ` var PRESET_UNIT = '${greenland[lang].unit}'; var PRESET_AMOUNT = ${amount}; var PRESET_ZOOM = 2; var PRESET_LAT = ${greenland.lat}; var PRESET_LON = ${greenland.lon};`,
  };
}

const PLACE_PAGES = []
  .concat(...LANGS.map(lang => placesFor(lang).map(p => placePage(p, lang))))
  .concat(LANGS.map(placesHubPage));


// ---- wildfires today (/incendios-forestales-hoy/, /en/wildfires-today/) -----
//
// Phase 3 of the strategy of 2026-12-02: every fire drawn as a circle of its
// burnt area at its own location, plus a free embed code for newsrooms (the
// cheapest way for this domain to earn links). Data: data/fires.json, a daily
// snapshot written by build/fires.js (EFFIS for Europe, NIFC for the US) and
// committed by .github/workflows/fires.yml, which then regenerates the site.
// The copy only states what the data says; no og:image (it would go stale).
const FIRES_DATA_PATH = path.join(ROOT, 'data', 'fires.json');
const FIRES_PATHS = { es: '/incendios-forestales-hoy/', en: '/en/wildfires-today/' };
const COUNTRY_NAMES = {
  es: { ES: 'España', PT: 'Portugal', FR: 'Francia', IT: 'Italia', GR: 'Grecia', HR: 'Croacia', CY: 'Chipre', AL: 'Albania', MK: 'Macedonia del Norte', BG: 'Bulgaria', RO: 'Rumanía', TR: 'Turquía', DZ: 'Argelia', TN: 'Túnez', MA: 'Marruecos', UA: 'Ucrania', ME: 'Montenegro', BA: 'Bosnia y Herzegovina', RS: 'Serbia', SY: 'Siria', LB: 'Líbano', IL: 'Israel', DE: 'Alemania', UK: 'Reino Unido', GB: 'Reino Unido', IE: 'Irlanda', SE: 'Suecia', FI: 'Finlandia', NO: 'Noruega', PL: 'Polonia', HU: 'Hungría', AT: 'Austria', SI: 'Eslovenia', SK: 'Eslovaquia', CZ: 'Chequia', LV: 'Letonia', LT: 'Lituania', EE: 'Estonia', XK: 'Kosovo', GE: 'Georgia', AM: 'Armenia', AZ: 'Azerbaiyán', LY: 'Libia', EG: 'Egipto', JO: 'Jordania', IQ: 'Irak', IR: 'Irán', RU: 'Rusia', US: 'Estados Unidos' },
  en: { ES: 'Spain', PT: 'Portugal', FR: 'France', IT: 'Italy', GR: 'Greece', HR: 'Croatia', CY: 'Cyprus', AL: 'Albania', MK: 'North Macedonia', BG: 'Bulgaria', RO: 'Romania', TR: 'Turkey', DZ: 'Algeria', TN: 'Tunisia', MA: 'Morocco', UA: 'Ukraine', ME: 'Montenegro', BA: 'Bosnia and Herzegovina', RS: 'Serbia', SY: 'Syria', LB: 'Lebanon', IL: 'Israel', DE: 'Germany', UK: 'United Kingdom', GB: 'United Kingdom', IE: 'Ireland', SE: 'Sweden', FI: 'Finland', NO: 'Norway', PL: 'Poland', HU: 'Hungary', AT: 'Austria', SI: 'Slovenia', SK: 'Slovakia', CZ: 'Czechia', LV: 'Latvia', LT: 'Lithuania', EE: 'Estonia', XK: 'Kosovo', GE: 'Georgia', AM: 'Armenia', AZ: 'Azerbaijan', LY: 'Libya', EG: 'Egypt', JO: 'Jordan', IQ: 'Iraq', IR: 'Iran', RU: 'Russia', US: 'United States' },
};

function loadFires() {
  try {
    return JSON.parse(fs.readFileSync(FIRES_DATA_PATH, 'utf8'));
  } catch (e) {
    return { fetchedAt: null, year: new Date().getUTCFullYear(), es: { recent: [], top: [] }, eu: { top: [] }, us: { active: [], top: [] } };
  }
}

function fireWhere(f, lang, withCountry) {
  const country = (COUNTRY_NAMES[lang][f.cc] || f.country || '');
  const parts = [f.name, f.place && f.place !== f.name ? f.place : ''].filter(Boolean);
  if (withCountry || !parts.length) parts.push(country);
  return parts.join(', ');
}

function fireRows(list, lang, opts = {}) {
  const es = lang === 'es';
  const home = homePath(lang);
  return list.map(f => {
    const z = zoomForHaAt(f.ha, f.lat);
    const where = fireWhere(f, lang, opts.withCountry);
    const fields = f.ha * 1e4 / (opts.usFields ? US_FIELD_FT2 * FT2_M2 : FOOTBALL_FIELD_M2);
    const fieldsTxt = fields < 10 ? fmt(fields, 1, lang) : fmt(Math.round(fields), 0, lang);
    const size = f.acres && !es
      ? `<b>${fmt(f.acres, 0, 'en')} acres</b><br><small>${fmt(f.ha, 0, 'en')} ha · ≈ ${fieldsTxt} ${opts.usFields ? 'American football fields' : 'football pitches'}</small>`
      : `<b>${fmt(f.ha, 0, lang)} ha</b><br><small>≈ ${fieldsTxt} ${es ? 'campos de fútbol' : 'football pitches'}${f.acres ? ` · ${fmt(f.acres, 0, lang)} acres` : ''}</small>`;
    const contained = f.contained !== undefined && f.contained !== null ? `<br><small>${f.contained} % ${es ? 'controlado' : 'contained'}</small>`.replace(' %', es ? ' %' : '%') : '';
    const mapHref = f.acres && !es
      ? `${home}?a=${f.acres}&amp;u=acre&amp;lat=${f.lat}&amp;lon=${f.lon}&amp;z=${z}`
      : `${home}?ha=${f.ha}&amp;lat=${f.lat}&amp;lon=${f.lon}&amp;z=${z}`;
    const title = es ? `Incendio de ${where}: ${fmt(f.ha, 0, 'es')} ha` : `${where} fire: ${f.acres ? fmt(f.acres, 0, 'en') + ' acres' : fmt(f.ha, 0, 'en') + ' ha'}`;
    const embed = `<iframe src="https://hectareometro.com/iframe.html?ha=${f.ha}&lat=${f.lat}&lon=${f.lon}&z=${z}&w=600&h=400" width="600" height="400" frameborder="0" loading="lazy" title="${title}"></iframe>\n<p style="font:13px sans-serif">${es ? 'Superficie quemada dibujada a escala por' : 'Burnt area drawn to scale by'} <a href="${BASE_URL}${FIRES_PATHS[lang]}">${es ? 'Hectareómetro' : 'Hectareometer'}</a>. ${es ? 'Datos' : 'Data'}: ${f.cc === 'US' ? 'NIFC' : 'EFFIS (Copernicus)'}.</p>`;
    return `          <tr><td>${f.date ? formatArticleDate(f.date, lang) : ''}</td><td><b>${escapeHtml(where)}</b>${contained}</td><td>${size}</td><td><a href="${mapHref}">${es ? 'Ver en el mapa' : 'See it on the map'}</a><details class="fire-embed"><summary>${es ? 'Insertar' : 'Embed'}</summary><textarea readonly rows="4" aria-label="${es ? 'Código para insertar' : 'Embed code'}">${escapeHtml(embed)}</textarea></details></td></tr>`;
  }).join('\n');
}

function fireTable(list, lang, empty, opts) {
  if (!list || !list.length) return `      <p><i>${empty}</i></p>`;
  const es = lang === 'es';
  return `      <div class="fires-wrap"><table class="equiv-table equiv-table-wide fires-table">
        <thead><tr><th>${es ? 'Fecha' : 'Date'}</th><th>${es ? 'Dónde' : 'Where'}</th><th>${es ? 'Superficie quemada' : 'Burnt area'}</th><th>${es ? 'Mapa' : 'Map'}</th></tr></thead>
        <tbody>
${fireRows(list, lang, opts)}
        </tbody>
      </table></div>`;
}

function firesPage(lang) {
  const es = lang === 'es';
  const d = loadFires();
  const year = d.year;
  const updated = d.fetchedAt ? formatArticleDate(d.fetchedAt.slice(0, 10), lang) : (es ? 'pendiente' : 'pending');
  const esRecent = d.es.recent || [];
  const esTop = d.es.top || [];
  const euTop = d.eu.top || [];
  const usActive = d.us.active || [];
  const usTop = d.us.top || [];
  // The map opens on the biggest fire that matters most to this reader.
  const hero = es
    ? ([...esRecent].sort((a, b) => b.ha - a.ha).find(f => f.ha >= 100) || esTop[0])
    : ([...usActive].sort((a, b) => b.ha - a.ha)[0] || usTop[0]);
  const heroHa = hero ? hero.ha : 1000;
  const heroWhere = hero ? fireWhere(hero, lang, !es && hero.cc !== 'US') : '';
  const biggestRecent = [...esRecent].sort((a, b) => b.ha - a.ha)[0];
  const articleLink = es ? '<a href="/hectareas-quemadas-incendios-espana/">lo que arde cada año en España</a>' : '';
  const intro = es ? `      <p>
        <b>Datos actualizados el ${updated}.</b> Aquí tienes los incendios forestales detectados por
        satélite en España en los últimos 30 días y los mayores de ${year}, cada uno con su superficie
        quemada dibujada a escala en el lugar donde ardió. El mapa de arriba muestra
        ${hero ? `el de <b>${escapeHtml(heroWhere)}</b>, con ${fmt(heroHa, 0, 'es')} hectáreas` : 'un incendio de mil hectáreas'}:
        arrástralo hasta tu ciudad para hacerte una idea de lo que supone.
      </p>

      <h2>Últimos incendios detectados en España</h2>
      <p>Incendios de más de 10 hectáreas en los últimos 30 días, del más reciente al más antiguo.</p>
${fireTable(esRecent, 'es', 'En los últimos 30 días no se ha detectado ningún incendio de más de 10 hectáreas en España.')}

      <h2>Los mayores incendios de ${year} en España</h2>
${fireTable(esTop, 'es', `Todavía no hay datos de ${year}.`)}
      <p>Para ver la serie de años anteriores, lee ${articleLink}.</p>

      <h2>Los mayores incendios de ${year} fuera de España</h2>
      <p>En el resto de Europa, Oriente Medio y el norte de África, según el mismo sistema europeo.</p>
${fireTable(euTop, 'es', `Todavía no hay datos de ${year}.`, { withCountry: true })}

      <h2>Estados Unidos, ahora</h2>
      <p>Incendios activos de más de 100 acres (40 hectáreas) que aún no están controlados del todo.</p>
${fireTable(usActive, 'es', 'Ahora mismo no hay ningún incendio activo de más de 100 acres en Estados Unidos.')}

      <h2>Para periodistas: inserta el mapa de un incendio</h2>
      <p>
        Cada incendio de las tablas tiene un botón <b>Insertar</b> con el código para poner su mapa en
        una noticia: el círculo con la superficie quemada sobre el lugar del incendio, que tus lectores
        pueden arrastrar hasta su ciudad. Es gratis y no hace falta pedir permiso; solo te pedimos que
        mantengas el enlace que acompaña al mapa. Si prefieres una cifra concreta, escríbela en el
        <a href="/">Hectareómetro</a> y usa «Compartir o insertar».
      </p>

      <h2>De dónde salen los datos</h2>
      <p>
        Los incendios de Europa salen del <b>Sistema Europeo de Información sobre Incendios Forestales
        (EFFIS)</b>, del programa Copernicus de la Unión Europea, que cartografía desde satélite la
        superficie quemada de cada incendio en Europa, Oriente Medio y el norte de África. Sus cifras son
        provisionales: pueden cambiar en los días siguientes y no siempre coinciden con las oficiales de
        cada comunidad autónoma, que se miden sobre el terreno. Los de Estados Unidos salen del
        <b>Centro Nacional Interagencias de Incendios (NIFC)</b>, que publica la superficie de cada
        incendio en acres y su porcentaje de contención. Esta página se actualiza una vez al día.
      </p>` : `      <p>
        <b>Data updated on ${updated}.</b> These are the wildfires burning in the United States right
        now and the largest of ${year} in the US and in Europe, each with its burnt area drawn to scale
        where it burned. The map above shows
        ${hero ? `the <b>${escapeHtml(heroWhere)}</b> fire, at ${hero.acres ? fmt(hero.acres, 0, 'en') + ' acres' : fmt(heroHa, 0, 'en') + ' hectares'}` : 'a 1,000-hectare fire'}:
        drag it to your own city to get a feel for its size.
      </p>

      <h2>Active wildfires in the US right now</h2>
      <p>Wildfires over 100 acres that are not fully contained yet, largest first.</p>
${fireTable(usActive, 'en', 'There are no active wildfires over 100 acres in the United States right now.', { usFields: true })}

      <h2>The largest US wildfires of ${year}</h2>
${fireTable(usTop, 'en', `No data for ${year} yet.`, { usFields: true })}

      <h2>The largest wildfires of ${year} in Europe</h2>
      <p>Mapped by satellite across Europe, the Middle East and North Africa.</p>
${fireTable(esTop.slice(0, 3).concat(euTop).sort((a, b) => b.ha - a.ha).slice(0, 10), 'en', `No data for ${year} yet.`, { withCountry: true })}

      <h2>For journalists: embed the map of a fire</h2>
      <p>
        Every fire in the tables has an <b>Embed</b> button with the code to put its map in a story: a
        circle with the burnt area over the place where it burned, which your readers can drag to their
        own town. It is free and needs no permission; we only ask you to keep the link that comes with
        the map. For any other figure, type it into the <a href="/en/">Hectareometer</a> and use
        "Share or embed".
      </p>

      <h2>Where the data comes from</h2>
      <p>
        US fires come from the <b>National Interagency Fire Center (NIFC)</b>, which publishes each
        incident with its size in acres, its containment and its point of origin. European fires come
        from the <b>European Forest Fire Information System (EFFIS)</b>, part of the EU's Copernicus
        programme, which maps the burnt area of each fire from satellite. Both are provisional and can
        change in the following days. This page is updated once a day.
      </p>`;
  const faqs = es ? [
    { q: '¿Cuántos incendios forestales hay hoy en España?', a: esRecent.length
      ? `En los últimos 30 días el satélite ha detectado ${esRecent.length} ${esRecent.length === 1 ? 'incendio' : 'incendios'} de más de 10 hectáreas en España; el mayor, el de ${fireWhere(biggestRecent, 'es')}, con ${fmt(biggestRecent.ha, 0, 'es')} hectáreas. La lista se actualiza cada día con los datos de EFFIS.`
      : 'En los últimos 30 días no se ha detectado ningún incendio de más de 10 hectáreas en España. La lista se actualiza cada día con los datos de EFFIS.' },
    { q: `¿Cuál ha sido el mayor incendio de ${year} en España?`, a: esTop.length
      ? `Según la cartografía por satélite de EFFIS, el de ${fireWhere(esTop[0], 'es')}, que empezó el ${formatArticleDate(esTop[0].date, 'es')} y quemó ${fmt(esTop[0].ha, 0, 'es')} hectáreas, unos ${fmt(Math.round(esTop[0].ha * 1e4 / FOOTBALL_FIELD_M2), 0, 'es')} campos de fútbol.`
      : `Todavía no hay datos de ${year}.` },
    { q: '¿De dónde salen los datos de los incendios?', a: 'De EFFIS, el sistema europeo de información sobre incendios del programa Copernicus, que mide desde satélite la superficie quemada; y, para Estados Unidos, del NIFC. Son cifras provisionales y pueden no coincidir con las oficiales de cada comunidad autónoma.' },
    { q: '¿Puedo insertar el mapa de un incendio en mi web?', a: 'Sí. Cada incendio tiene un botón Insertar con el código del mapa. Es gratis y no hace falta pedir permiso; solo pedimos mantener el enlace que lo acompaña.' },
    { q: '¿Por qué un círculo y no la forma del incendio?', a: 'Porque el objetivo es entender su tamaño: el círculo tiene exactamente la superficie quemada y se puede arrastrar hasta tu ciudad para compararla con algo que conoces.' },
  ] : [
    { q: 'How many wildfires are burning in the US right now?', a: usActive.length
      ? `${usActive.length} ${usActive.length === 1 ? 'wildfire' : 'wildfires'} over 100 acres ${usActive.length === 1 ? 'is' : 'are'} not fully contained yet, according to NIFC; the largest is ${fireWhere(usActive[0], 'en')}, at ${fmt(usActive[0].acres, 0, 'en')} acres. The list is updated every day.`
      : 'No wildfire over 100 acres is active in the United States right now, according to NIFC. The list is updated every day.' },
    { q: `What was the largest US wildfire of ${year}?`, a: usTop.length
      ? `According to NIFC, ${fireWhere(usTop[0], 'en')}, discovered on ${formatArticleDate(usTop[0].date, 'en')}, at ${fmt(usTop[0].acres, 0, 'en')} acres (${fmt(usTop[0].ha, 0, 'en')} hectares).`
      : `No data for ${year} yet.` },
    { q: 'Where does the wildfire data come from?', a: 'US fires come from the National Interagency Fire Center (NIFC) and European fires from EFFIS, the EU Copernicus fire information system, which maps burnt areas from satellite. Both figures are provisional.' },
    { q: 'Can I embed the map of a fire on my website?', a: 'Yes. Every fire has an Embed button with the code for its map. It is free and needs no permission; we only ask you to keep the link that comes with it.' },
    { q: 'Why a circle instead of the shape of the fire?', a: 'Because the point is to understand its size: the circle has exactly the burnt area, and you can drag it to your own city to compare it with a place you know.' },
  ];
  const other = es ? 'en' : 'es';
  const unitAcre = !es && hero && hero.acres;
  return {
    key: 'fires', lang, section: 'incendios', ha: heroHa, unit: unitAcre ? 'acre' : 'ha', noOg: true,
    landingPath: FIRES_PATHS[lang], slug: es ? 'incendios-forestales-hoy' : 'wildfires-today',
    alternates: { es: FIRES_PATHS.es, en: FIRES_PATHS.en },
    title: es
      ? 'Incendios forestales hoy en España: cada incendio, dibujado en el mapa | Hectareómetro'
      : 'Wildfires today: how big is each fire, drawn on a map | Hectareometer',
    description: es
      ? `Los incendios forestales detectados por satélite en España en los últimos 30 días y los mayores de ${year}, con la superficie quemada dibujada a escala. Datos de EFFIS, actualizados cada día.`
      : `Active US wildfires and the largest of ${year} in the US and Europe, each with its burnt area drawn to scale on a map. NIFC and EFFIS data, updated daily.`,
    h1: es ? 'Incendios forestales hoy: cada incendio, dibujado a escala' : 'Wildfires today: how big is each fire',
    sub: es
      ? `La superficie quemada de cada incendio, sobre el mapa y en hectáreas. Actualizado el ${updated}.`
      : `The burnt area of each fire, on the map and in acres. Updated on ${updated}.`,
    intro, faqs,
    question: faqs[0].q, answer: faqs[0].a,
    linkLabel: es ? 'Incendios forestales hoy' : 'Wildfires today',
    ladderOverride: '',
    relatedHeading: es ? 'Superficies quemadas para comparar' : 'Burnt areas to compare',
    relatedHtml: (es
      ? ['/hectareas-quemadas-incendios-espana/|Hectáreas quemadas por año en España', '/1000-hectareas/|1.000 hectáreas', '/10000-hectareas/|10.000 hectáreas', '/100000-hectareas/|100.000 hectáreas', `${PLACES_HUB.es.path}|${PLACES_HUB.es.label}`]
      : ['/en/1000-hectares/|1,000 hectares', '/en/1000-acres/|1,000 acres', '/en/100000-hectares/|100,000 hectares', '/en/how-big-is-rhode-island/|How big is Rhode Island?', `${PLACES_HUB.en.path}|${PLACES_HUB.en.label}`])
      .map(x => x.split('|')).map(([href, label]) => `        <li><a href="${href}">${escapeHtml(label)}</a></li>`).join('\n'),
    presetExtra: `${unitAcre ? ` var PRESET_UNIT = 'acre'; var PRESET_AMOUNT = ${hero.acres};` : ''} var PRESET_ZOOM = ${hero ? zoomForHaAt(heroHa, hero.lat) : 12}; var PRESET_LAT = ${hero ? hero.lat : 40.4169}; var PRESET_LON = ${hero ? hero.lon : -3.7033};`,
  };
}

const FIRE_PAGES = LANGS.map(firesPage);


const ARTICLES = [burnedAreaArticle(), awsAragonArticle(), eclipseArticle(), solarPlantArticle(), areaUnitsArticle('es'), areaUnitsArticle('en'), acreArticle('es'), acreArticle('en'), fanegaArticle(), hectareOriginArticle('es'), hectareOriginArticle('en'), gta6MapArticle('es'), gta6MapArticle('en'), footballFieldArticle()];

// ---- liters landing pages ------------------------------------------------

function literSlugFor(lang, l) {
  return lang === 'es' ? `${l}-litros` : `${l}-liters`;
}

function literPathFor(lang, l) {
  const prefix = lang === 'es' ? '' : '/en';
  return `${prefix}/${literSlugFor(lang, l)}/`;
}

function literFullUrl(lang, l) {
  return BASE_URL + literPathFor(lang, l);
}

function buildLiterHreflang(l) {
  const lines = LANGS.map(lg => `<link rel="alternate" hreflang="${lg}" href="${literFullUrl(lg, l)}">`);
  lines.push(`<link rel="alternate" hreflang="x-default" href="${literFullUrl('es', l)}">`);
  return lines.join('\n');
}

function buildLiterLangSwitch(lang, l) {
  const other = lang === 'es' ? 'en' : 'es';
  return `<a href="${literPathFor(other, l)}" hreflang="${other}">${UI[lang].switchLabel}</a>`;
}

// Amount chips + the tool link; liters articles moved to relatedArticlesBlock.
function relatedLiterLinks(lang, currentKey) {
  const links = LITER_QUANTITIES.filter(l => l !== currentKey)
    .map(l => `        <li><a href="${literPathFor(lang, l)}">${escapeHtml(literPage(lang, l).linkLabel)}</a></li>`);
  const toolLabel = lang === 'es' ? 'La herramienta de litros' : 'The liters tool';
  links.push(`        <li><a href="${litersPath(lang)}">${toolLabel}</a></li>`);
  links.push(`        <li><a href="${volumeConverterPath(lang)}">${escapeHtml(UI[lang].volumeConverterChipLabel)}</a></li>`);
  return links.join('\n');
}

// In Spanish, an exact million takes "de": "1.000.000 de litros".
function literNoun(lang, l) {
  const n = fmt(l, 0, lang);
  if (lang === 'es') {
    return l >= 1000000 && l % 1000000 === 0 ? `${n} de litros` : `${n} litros`;
  }
  return `${n} litres`;
}

function literPage(lang, l) {
  const unit = litersLib.pickLiterUnit(l);
  const picto = litersLib.buildPictogram(l, unit, lang);
  const phraseHtml = litersLib.buildLiterPhrase(l, unit.id, lang);
  const phrasePlain = phraseHtml.replace(/<[^>]+>/g, '').replace(/^≈ /, '');
  const countPlain = picto.countText.replace(/^≈ /, '');
  const noun = literNoun(lang, l);
  const m3 = l / 1000;
  const m3Text = fmt(m3, m3 < 10 ? 1 : 0, lang);
  const gal = l / litersData.GALLON_LITERS;
  const galText = fmt(Math.round(gal), 0, lang);

  if (lang === 'es') {
    // "¿Cuánto ES un 1.000.000 de litros?" but "¿Cuánto SON 500 litros?".
    const verb = l >= 1000000 && l % 1000000 === 0 ? 'es' : 'son';
    const title = `¿Cuánto ${verb} ${noun} de agua? Visualízalo con iconos | Hectareómetro`;
    const h1 = `¿Cuánto ${verb} ${noun} de agua?`;
    const description = `¿Cuánto ${verb} ${noun}? Aproximadamente ${countPlain}: ${phrasePlain}. Míralo dibujado con iconos, de vasos de agua a piscinas olímpicas.`;
    const answer = `${noun.charAt(0).toUpperCase() + noun.slice(1)} de agua son aproximadamente ${countPlain}, es decir, ${phrasePlain}. En otras unidades: ${m3Text} m³ o unos ${galText} galones.`;
    const intro = [
      `<p>El dibujo de arriba muestra <b>${noun} de agua</b> como ${countPlain}: cada icono representa ${unit.es.legend}. Es ${phraseHtml.replace(/^≈ /, 'aproximadamente ')}.</p>`,
      `<p>En otras unidades, ${noun} son <b>${m3Text} metros cúbicos</b> o unos <b>${galText} galones</b>. Cambia el número en la herramienta o elige otra referencia para el dibujo (vasos, bañeras, camiones cisterna, piscinas olímpicas…) con el selector «Ver».</p>`,
    ].join('\n      ');
    return {
      section: 'litros', lang, key: l, l, title, description, h1, intro,
      question: h1, answer, linkLabel: `${fmt(l, 0, lang)} litros`,
      faqs: [
        { q: h1, a: answer },
        {
          q: `¿Cuántos metros cúbicos ${verb} ${noun}?`,
          a: `${m3Text} metros cúbicos. Un metro cúbico son exactamente 1.000 litros, así que basta con dividir entre mil.`,
        },
        {
          q: `¿Cuántos galones ${verb} ${noun}?`,
          a: `Unos ${galText} galones estadounidenses. Un galón US equivale a 3,785 litros (el galón imperial británico, a 4,546).`,
        },
      ],
    };
  }
  const title = `How much is ${noun} of water? See it with icons | Hectareometer`;
  const h1 = `How much is ${noun} of water?`;
  const description = `How much is ${noun}? About ${countPlain}: ${phrasePlain}. See it drawn with icons, from glasses of water to Olympic swimming pools.`;
  const answer = `${noun.charAt(0).toUpperCase() + noun.slice(1)} of water is about ${countPlain}, i.e. ${phrasePlain}. In other units: ${m3Text} m³ or about ${galText} US gallons.`;
  const intro = [
    `<p>The drawing above shows <b>${noun} of water</b> as ${countPlain}: each icon represents ${unit.en.legend}. It is ${phraseHtml.replace(/^≈ /, 'roughly ')}.</p>`,
    `<p>In other units, ${noun} is <b>${m3Text} cubic metres</b> or about <b>${galText} US gallons</b>. Change the number in the tool or pick another reference for the drawing (glasses, bathtubs, tanker trucks, Olympic pools…) with the "Show" selector.</p>`,
  ].join('\n      ');
  return {
    section: 'litros', lang, key: l, l, title, description, h1, intro,
    question: h1, answer, linkLabel: `${fmt(l, 0, lang)} litres`,
    faqs: [
      { q: h1, a: answer },
      {
        q: `How many cubic metres are ${noun}?`,
        a: `${m3Text} cubic metres. One cubic metre is exactly 1,000 litres, so you just divide by a thousand.`,
      },
      {
        q: `How many gallons are ${noun}?`,
        a: `About ${galText} US gallons. One US gallon is 3.785 litres (a British imperial gallon is 4.546).`,
      },
    ],
  };
}

// ---- editorial liters articles (bilingual: es + en) -----------------------

// Olympic pool: 50 × 25 m, 2 m minimum depth = 2,500 m³ = 2,500,000 L (World
// Aquatics facilities rules). Competition pools (Olympics/World Champs) are
// usually built to 3 m → 3,750 m³. Average Spanish water price 2.02 €/m³
// (supply + sanitation; INE, Estadística sobre el suministro y saneamiento del
// agua). Retail reference prices for the per-litre comparison: bottled water
// ~0.50 €/L in a supermarket, ~2.50 €/L in a bar.
const POOL_LITERS = 2500000;
const WATER_PRICE_EUR_M3 = 2.02;
const BOTTLE_SUPERMARKET_EUR_L = 0.50;
const BOTTLE_BAR_EUR_L = 2.50;

// Cubic hectometre article. 1 hm³ = cube 100 m per side = 1,000,000 m³ =
// 1,000,000,000 L = 400 Olympic pools. Total Spanish reservoir capacity
// ≈ 56,000 hm³ (46,915 hm³ = 83.7% of total, MITECO Boletín Hidrológico
// Semanal, abril 2026 → ~56,050 hm³). Largest reservoir: La Serena (Badajoz,
// río Zújar) 3,220 hm³ — the biggest in Spain, 3rd in Europe (CH Guadiana).
// Domestic consumption 128 L/person/day (INE, validated 2026-07-13).
const SPAIN_RESERVOIR_CAPACITY_HM3 = 56000;
const LA_SERENA_HM3 = 3220;

// es ↔ en slugs for the pool article; used for canonical + hreflang cross-refs.
const POOL_ALTERNATES = {
  es: '/cuantos-litros-piscina-olimpica/',
  en: '/en/how-many-litres-in-an-olympic-swimming-pool/',
};

function poolArticle(lang) {
  const es = lang === 'es';
  // es-ES leaves 4-digit numbers ungrouped ("5050"); force the thousands
  // separator so these figures match the hardcoded copy around them.
  const grpLocale = es ? 'es-ES' : 'en-GB';
  const fmtG = n => n.toLocaleString(grpLocale, { useGrouping: 'always', maximumFractionDigits: 0 });
  const tankers = Math.round(POOL_LITERS / 30000); // 83
  const bathtubs = fmtG(Math.round(POOL_LITERS / 150)); // 16.667 / 16,667
  const bathYears = Math.floor((POOL_LITERS / 150) / 365); // 45 (one bathtub a day; ~45.7)
  const poolsPerHm3 = fmtG(1e9 / POOL_LITERS); // 400
  const gallons = fmtG(Math.round(POOL_LITERS / litersData.GALLON_LITERS)); // 660.430
  const cost2m = fmtG(Math.round((POOL_LITERS / 1000) * WATER_PRICE_EUR_M3)); // 5.050
  const cost3m = fmtG(Math.round(3750 * WATER_PRICE_EUR_M3)); // 7.575
  // Per-litre tap-water price and how many tap litres a bottle's price buys.
  const pricePerLiter = WATER_PRICE_EUR_M3 / 1000; // 0,00202 €
  const centsPerLiter = fmt(pricePerLiter * 100, 1, lang); // 0,2 / 0.2
  const priceM3 = fmt(WATER_PRICE_EUR_M3, 2, lang); // 2,02 / 2.02
  const superPrice = fmt(BOTTLE_SUPERMARKET_EUR_L, 2, lang); // 0,50 / 0.50
  const barPrice = fmt(BOTTLE_BAR_EUR_L, 2, lang); // 2,50 / 2.50
  const superEquiv = fmtG(Math.round(BOTTLE_SUPERMARKET_EUR_L / pricePerLiter)); // 248
  const barEquiv = fmtG(Math.round(BOTTLE_BAR_EUR_L / pricePerLiter)); // 1.238
  const INE_URL = 'https://www.ine.es/dyngs/INEbase/operacion.htm?c=Estadistica_C&cid=1254736176834&menu=ultiDatos&idp=1254735976602';

  if (es) {
    const intro = `      <p>
        Una <b>piscina olímpica</b> contiene unos <b><a href="/2500000-litros/">2,5 millones de
        litros</a></b> de agua, es decir, <b>2.500 metros cúbicos</b>. Esa es la cifra con la
        profundidad mínima que exige el reglamento (2 metros); en las piscinas de competición, que
        suelen tener 3 metros de fondo, el volumen sube hasta unos <b>3,75 millones de litros</b>
        (3.750 m³). El dibujo de arriba reparte esos 2,5 millones de litros en unos
        <b>${tankers} camiones cisterna</b>: cambia la referencia con el selector «Ver» para verla
        en bañeras, vasos o lo que quieras.
      </p>

      <h2>¿Cuánto mide una piscina olímpica?</h2>
      <p>
        Las medidas están fijadas por el reglamento de instalaciones de
        <a href="https://www.worldaquatics.com/" target="_blank" rel="noopener">World Aquatics</a>
        (la antigua FINA), el organismo que rige la natación mundial:
      </p>
      <table class="equiv-table">
        <thead><tr><th>Dimensión</th><th>Medida oficial</th></tr></thead>
        <tbody>
          <tr><td>Largo</td><td>50 metros</td></tr>
          <tr><td>Ancho</td><td>25 metros</td></tr>
          <tr><td>Calles</td><td>10 calles de 2,5 metros</td></tr>
          <tr><td>Profundidad mínima</td><td>2 metros (3 m en competición)</td></tr>
          <tr><td>Superficie del agua</td><td>1.250 m² (0,125 hectáreas)</td></tr>
        </tbody>
      </table>
      <p>
        Con 50 × 25 metros y 2 metros de fondo salen <b>2.500 m³</b>, que son esos 2,5 millones de
        litros. En galones estadounidenses, unos <b>${gallons} galones</b>.
      </p>

      <h2>Una piscina olímpica, en cosas que sí te imaginas</h2>
      <p>Pincha en cualquier cifra para verla dibujada arriba a escala:</p>
      <ul class="examples-list">
        <li>Unas <b><a href="/litros/?l=2500000&v=banera">${bathtubs} bañeras</a></b> llenas (más de ${bathYears} años llenando una bañera al día).</li>
        <li>Unos <b><a href="/litros/?l=2500000&v=cisterna">${tankers} camiones cisterna</a></b> de agua (30.000 litros cada uno).</li>
        <li><a href="/litros/?l=2500000">Aproximadamente lo que bebe en un día toda la población de
          Baleares</a> (aunque de <i>beber</i>, apenas gastamos 2 litros al día por persona).</li>
        <li>La cuadragésima parte de un <b><a href="/litros/?l=1&u=hm3">hectómetro cúbico</a></b>, la
          unidad de los embalses: en 1 hm³ caben <b>${poolsPerHm3} piscinas olímpicas</b>.</li>
      </ul>

      <h2>¿Cuánto cuesta llenar una piscina olímpica?</h2>
      <p>
        En España el metro cúbico de agua cuesta de media <b>${priceM3} €</b>
        (dato del <a href="${INE_URL}" target="_blank" rel="noopener">INE</a>,
        sumando suministro y saneamiento). Llenar los 2.500 m³ de una piscina olímpica costaría, solo
        de agua, alrededor de <b>${cost2m} €</b>; si es una piscina de competición de 3 metros de
        fondo (3.750 m³), unos <b>${cost3m} €</b>. Es una estimación: el precio varía mucho de una
        ciudad a otra y no incluye el tratamiento ni la parte fija de la factura.
      </p>

      <h2>¿Cuánto cuesta un litro de agua?</h2>
      <p>
        Como un metro cúbico son 1.000 litros, para saber lo que cuesta un litro de agua del grifo
        basta con dividir el precio del metro cúbico entre 1.000. A <b>${priceM3} €/m³</b>,
        un <b>litro de agua del grifo</b> sale por unos <b>0,002 €</b>: apenas <b>${centsPerLiter} céntimos</b>.
        Puesto así se entiende por qué el agua embotellada, y no digamos la de un bar, es cientos o
        miles de veces más cara que abrir el grifo:
      </p>
      <table class="equiv-table">
        <thead><tr><th>Un litro de agua…</th><th>Precio por litro</th></tr></thead>
        <tbody>
          <tr><td>Del grifo</td><td>~0,002 € (${centsPerLiter} céntimos)</td></tr>
          <tr><td>Embotellada, en el supermercado</td><td>${superPrice} € (unos ${superEquiv} litros de agua del grifo)</td></tr>
          <tr><td>En un bar</td><td>${barPrice} € (unos ${barEquiv} litros de agua del grifo)</td></tr>
        </tbody>
      </table>
      <p>
        Dicho de otro modo: por lo que cuesta una botella de agua de <b>${barPrice} €</b>
        en un bar tendrías <b>${barEquiv} litros</b> saliendo del grifo de tu casa.
      </p>

      <h2>Preguntas frecuentes</h2>
      <dl class="faq">
        <dt>¿Cuántos litros tiene una piscina olímpica?</dt>
        <dd>Una piscina olímpica (50 × 25 metros, 2 metros de profundidad mínima) contiene unos
          <b><a href="/2500000-litros/">2,5 millones de litros</a></b>, es decir, 2.500 metros
          cúbicos. Con la profundidad de competición de 3 metros llega hasta unos 3,75 millones de
          litros (3.750 m³).</dd>

        <dt>¿Cuánto mide una piscina olímpica?</dt>
        <dd>Mide 50 metros de largo por 25 de ancho, repartidos en 10 calles de 2,5 metros, con una
          profundidad mínima de 2 metros (3 en competición), según el reglamento de World Aquatics.</dd>

        <dt>¿Cuántas bañeras o camiones cisterna caben en una piscina olímpica?</dt>
        <dd>Unas <a href="/litros/?l=2500000&v=banera">${bathtubs} bañeras</a> llenas (de 150 litros) o unos
          <a href="/litros/?l=2500000&v=cisterna">${tankers} camiones cisterna</a> (de 30.000 litros).</dd>

        <dt>¿Cuánto cuesta llenar una piscina olímpica?</dt>
        <dd>A ${priceM3} €/m³ (precio medio del agua en España, INE), unos
          ${cost2m} € de agua para los 2.500 m³ con 2 metros de profundidad, y alrededor de
          ${cost3m} € para una piscina de competición de 3 metros (3.750 m³).</dd>
      </dl>
      <p>
        ¿Quieres visualizar otras cantidades de agua? Prueba la
        <a href="/litros/">herramienta de litros</a>, mira cuánto es
        <a href="/100000-litros/">100.000 litros</a> o cuánto ocupa
        <a href="/litros/?l=1&u=hm3">un hectómetro cúbico</a>. Y si lo tuyo son las superficies o las
        distancias, tienes el <a href="/">Hectareómetro</a> y la herramienta de
        <a href="/distancias/">distancias</a>.
      </p>`;
    return {
      section: 'litros', lang: 'es', key: 'piscina-olimpica', l: POOL_LITERS,
      family: 'litros', published: '2026-07-14', modified: '2026-07-14',
      slug: 'cuantos-litros-piscina-olimpica',
      path: POOL_ALTERNATES.es, alternates: POOL_ALTERNATES,
      title: '¿Cuántos litros tiene una piscina olímpica? Medidas y equivalencias | Hectareómetro',
      description: 'Una piscina olímpica tiene unos 2,5 millones de litros (2.500 m³): unas 16.667 bañeras o 83 camiones cisterna. Medidas oficiales, equivalencias y cuánto cuesta llenarla.',
      h1: '¿Cuántos litros de agua tiene una piscina olímpica?',
      intro,
      question: '¿Cuántos litros tiene una piscina olímpica?',
      answer: 'Una piscina olímpica (50 × 25 metros y 2 metros de profundidad mínima) contiene unos 2,5 millones de litros de agua, es decir, 2.500 metros cúbicos. En las piscinas de competición, con 3 metros de fondo, sube hasta unos 3,75 millones de litros (3.750 m³).',
      faqs: [
        { q: '¿Cuántos litros tiene una piscina olímpica?', a: 'Una piscina olímpica (50 × 25 metros, 2 metros de profundidad mínima) contiene unos 2,5 millones de litros, es decir, 2.500 metros cúbicos. Con la profundidad de competición de 3 metros llega hasta unos 3,75 millones de litros (3.750 m³).' },
        { q: '¿Cuánto mide una piscina olímpica?', a: 'Mide 50 metros de largo por 25 de ancho, repartidos en 10 calles de 2,5 metros, con una profundidad mínima de 2 metros (3 en competición), según el reglamento de World Aquatics.' },
        { q: '¿Cuántas bañeras o camiones cisterna caben en una piscina olímpica?', a: 'Unas 16.667 bañeras llenas (de 150 litros) o unos 83 camiones cisterna (de 30.000 litros).' },
        { q: '¿Cuánto cuesta llenar una piscina olímpica?', a: `A ${priceM3} €/m³ (precio medio del agua en España, INE), unos ${cost2m} € de agua para los 2.500 m³ con 2 metros de profundidad, y alrededor de ${cost3m} € para una piscina de competición de 3 metros (3.750 m³).` },
      ],
      linkLabel: '¿Cuántos litros tiene una piscina olímpica?',
    };
  }

  // English
  const intro = `      <p>
        An <b>Olympic swimming pool</b> holds about <b><a href="/en/2500000-liters/">2.5 million
        litres</a></b> of water, i.e. <b>2,500 cubic metres</b>. That is the figure at the minimum
        depth the rules require (2 metres); competition pools, usually built 3 metres deep, hold up
        to about <b>3.75 million litres</b> (3,750 m³). The drawing above splits those 2.5 million
        litres into roughly <b>${tankers} tanker trucks</b>: use the "Show" selector to see it in
        bathtubs, glasses or whatever you like.
      </p>

      <h2>How big is an Olympic swimming pool?</h2>
      <p>
        The dimensions are set by the facilities rules of
        <a href="https://www.worldaquatics.com/" target="_blank" rel="noopener">World Aquatics</a>
        (formerly FINA), the world governing body of swimming:
      </p>
      <table class="equiv-table">
        <thead><tr><th>Dimension</th><th>Official size</th></tr></thead>
        <tbody>
          <tr><td>Length</td><td>50 metres</td></tr>
          <tr><td>Width</td><td>25 metres</td></tr>
          <tr><td>Lanes</td><td>10 lanes of 2.5 metres</td></tr>
          <tr><td>Minimum depth</td><td>2 metres (3 m in competition)</td></tr>
          <tr><td>Water surface</td><td>1,250 m² (0.125 hectares)</td></tr>
        </tbody>
      </table>
      <p>
        At 50 × 25 metres and 2 metres deep you get <b>2,500 m³</b>, which is those 2.5 million
        litres. In US gallons, about <b>${gallons} gallons</b>.
      </p>

      <h2>An Olympic pool, in things you can actually picture</h2>
      <p>Click any figure to see it drawn to scale above:</p>
      <ul class="examples-list">
        <li>About <b><a href="/en/liters/?l=2500000&v=banera">${bathtubs} full bathtubs</a></b> (over ${bathYears} years of filling one bathtub a day).</li>
        <li>About <b><a href="/en/liters/?l=2500000&v=cisterna">${tankers} tanker trucks</a></b> of water (30,000 litres each).</li>
        <li><a href="/en/liters/?l=2500000">Roughly what the entire population of the Balearic
          Islands drinks in a day</a> (though as <i>drinking</i> water we only use about 2 litres a
          day each).</li>
        <li>One fortieth of a <b><a href="/en/liters/?l=1&u=hm3">cubic hectometre</a></b>, the unit
          used for reservoirs: 1 hm³ holds <b>${poolsPerHm3} Olympic pools</b>.</li>
      </ul>

      <h2>How much does it cost to fill an Olympic swimming pool?</h2>
      <p>
        In Spain a cubic metre of water costs <b>€${priceM3}</b> on average
        (<a href="${INE_URL}" target="_blank" rel="noopener">INE</a> figure, supply plus sanitation).
        Filling the 2,500 m³ of an Olympic pool would cost, for the water alone, around
        <b>€${cost2m}</b>; for a 3-metre competition pool (3,750 m³), about <b>€${cost3m}</b>. It is
        only an estimate: the price varies a lot from town to town and excludes treatment and the
        fixed part of the bill.
      </p>

      <h2>How much does a litre of water cost?</h2>
      <p>
        Since a cubic metre is 1,000 litres, to work out what a litre of tap water costs you just
        divide the price of a cubic metre by 1,000. At <b>€${priceM3}/m³</b>, a <b>litre of tap
        water</b> costs about <b>€0.002</b>: barely <b>${centsPerLiter} cents</b>. Put that way, it
        is clear why bottled water — let alone water at a bar — is hundreds or thousands of times
        more expensive than turning on the tap:
      </p>
      <table class="equiv-table">
        <thead><tr><th>A litre of water…</th><th>Price per litre</th></tr></thead>
        <tbody>
          <tr><td>From the tap</td><td>~€0.002 (${centsPerLiter} cents)</td></tr>
          <tr><td>Bottled, at the supermarket</td><td>€${superPrice} (about ${superEquiv} litres of tap water)</td></tr>
          <tr><td>At a bar</td><td>€${barPrice} (about ${barEquiv} litres of tap water)</td></tr>
        </tbody>
      </table>
      <p>
        Put another way: for what a <b>€${barPrice}</b> bottle of water costs at a bar you would get
        <b>${barEquiv} litres</b> straight from the tap at home.
      </p>

      <h2>Frequently asked questions</h2>
      <dl class="faq">
        <dt>How many litres are in an Olympic swimming pool?</dt>
        <dd>An Olympic swimming pool (50 × 25 metres, 2-metre minimum depth) holds about
          <b><a href="/en/2500000-liters/">2.5 million litres</a></b>, i.e. 2,500 cubic metres. At
          the 3-metre competition depth it reaches about 3.75 million litres (3,750 m³).</dd>

        <dt>How big is an Olympic swimming pool?</dt>
        <dd>It is 50 metres long by 25 metres wide, split into 10 lanes of 2.5 metres, with a minimum
          depth of 2 metres (3 in competition), under the World Aquatics rules.</dd>

        <dt>How many bathtubs or tanker trucks fit in an Olympic swimming pool?</dt>
        <dd>About <a href="/en/liters/?l=2500000&v=banera">${bathtubs} full bathtubs</a> (150 litres each) or about
          <a href="/en/liters/?l=2500000&v=cisterna">${tankers} tanker trucks</a> (30,000 litres each).</dd>

        <dt>How much does it cost to fill an Olympic swimming pool?</dt>
        <dd>At €${priceM3}/m³ (Spain's average water price, INE), about €${cost2m} of water for the
          2,500 m³ at 2 metres deep, and around €${cost3m} for a 3-metre competition pool
          (3,750 m³).</dd>
      </dl>
      <p>
        Want to picture other amounts of water? Try the
        <a href="/en/liters/">liters tool</a>, see how much
        <a href="/en/100000-liters/">100,000 litres</a> is or how big
        <a href="/en/liters/?l=1&u=hm3">a cubic hectometre</a> is. And if you are after areas or
        distances, there is the <a href="/en/">Hectareometer</a> and the
        <a href="/en/distances/">distances tool</a>.
      </p>`;
  return {
    section: 'litros', lang: 'en', key: 'piscina-olimpica', l: POOL_LITERS,
    family: 'litros', published: '2026-07-14', modified: '2026-07-14',
    slug: 'how-many-litres-in-an-olympic-swimming-pool',
    path: POOL_ALTERNATES.en, alternates: POOL_ALTERNATES,
    title: 'How many litres are in an Olympic swimming pool? Size & equivalents | Hectareometer',
    description: 'An Olympic swimming pool holds about 2.5 million litres (2,500 m³): some 16,667 bathtubs or 83 tanker trucks. Official size, equivalents and what it costs to fill.',
    h1: 'How many litres of water are in an Olympic swimming pool?',
    intro,
    question: 'How many litres are in an Olympic swimming pool?',
    answer: 'An Olympic swimming pool (50 × 25 metres and a 2-metre minimum depth) holds about 2.5 million litres of water, i.e. 2,500 cubic metres. Competition pools, at 3 metres deep, hold up to about 3.75 million litres (3,750 m³).',
    faqs: [
      { q: 'How many litres are in an Olympic swimming pool?', a: 'An Olympic swimming pool (50 × 25 metres, 2-metre minimum depth) holds about 2.5 million litres, i.e. 2,500 cubic metres. At the 3-metre competition depth it reaches about 3.75 million litres (3,750 m³).' },
      { q: 'How big is an Olympic swimming pool?', a: 'It is 50 metres long by 25 metres wide, split into 10 lanes of 2.5 metres, with a minimum depth of 2 metres (3 in competition), under the World Aquatics rules.' },
      { q: 'How many bathtubs or tanker trucks fit in an Olympic swimming pool?', a: 'About 16,667 full bathtubs (150 litres each) or about 83 tanker trucks (30,000 litres each).' },
      { q: 'How much does it cost to fill an Olympic swimming pool?', a: `At €${priceM3}/m³ (Spain's average water price, INE), about €${cost2m} of water for the 2,500 m³ at 2 metres deep, and around €${cost3m} for a 3-metre competition pool (3,750 m³).` },
    ],
    linkLabel: 'How many litres are in an Olympic swimming pool?',
  };
}

// ¿Cuánto es un hectómetro cúbico? Spanish-only editorial (es + x-default).
// The embedded tool is preset to 1 hm³ = 1e9 L, which the pictogram draws as
// 400 Olympic pools; the copy matches that drawing.
function cubicHectometreArticle() {
  const INE_URL = 'https://www.ine.es/dyngs/INEbase/operacion.htm?c=Estadistica_C&cid=1254736176834&menu=ultiDatos&idp=1254735976602';
  const MITECO_URL = 'https://www.miteco.gob.es/es/agua/temas/evaluacion-de-los-recursos-hidricos/boletin-hidrologico.html';
  const SERENA_URL = 'https://es.wikipedia.org/wiki/Embalse_de_La_Serena';
  const intro = `      <p>
        En los telediarios de verano se repite el dato: «los embalses están al 55 %» o «ha entrado
        un <b>hectómetro cúbico</b> de agua». Pero casi nadie tiene una imagen mental de cuánto es
        eso. Un <b>hectómetro cúbico (hm³)</b> es la unidad con la que se mide el agua embalsada en
        España, y equivale a <b>mil millones de litros</b>: 1.000.000 de metros cúbicos, o el agua
        que cabe en <b><a href="/litros/?l=1&u=hm3">400 piscinas olímpicas</a></b>. El dibujo de
        arriba reparte justo ese hectómetro cúbico en esas 400 piscinas.
      </p>

      <h2>¿Qué es exactamente un hectómetro cúbico?</h2>
      <p>
        Un hectómetro son <b>100 metros</b> (del prefijo <i>hecto-</i>, cien). Un hectómetro cúbico
        es, por tanto, el volumen de un <b>cubo de 100 metros de lado</b>: 100 × 100 × 100 =
        <b>1.000.000 de metros cúbicos</b>. Y como cada metro cúbico son 1.000 litros, un hm³ son
        <b>1.000 millones de litros</b> (mil millones, 10⁹). Piensa en un cubo de agua tan alto como
        un edificio de 30 plantas y con la base de un campo de fútbol y medio: eso es un hm³.
      </p>
      <table class="equiv-table">
        <thead><tr><th>1 hectómetro cúbico (hm³) es…</th><th>Equivale a</th></tr></thead>
        <tbody>
          <tr><td>En metros cúbicos</td><td>1.000.000 m³</td></tr>
          <tr><td>En litros</td><td>1.000.000.000 L (mil millones)</td></tr>
          <tr><td>Forma</td><td>un cubo de 100 × 100 × 100 metros</td></tr>
          <tr><td>En piscinas olímpicas</td><td>400 piscinas</td></tr>
          <tr><td>En camiones cisterna</td><td>unos 33.333 (de 30.000 litros)</td></tr>
        </tbody>
      </table>

      <h2>Un hectómetro cúbico, en cosas que sí te imaginas</h2>
      <p>Pincha en cualquier cifra para verla dibujada arriba a escala:</p>
      <ul class="examples-list">
        <li><b><a href="/litros/?l=1&u=hm3">400 piscinas olímpicas</a></b> llenas hasta el borde
          (cada una, <a href="/cuantos-litros-piscina-olimpica/">2,5 millones de litros</a>).</li>
        <li>Unos <b><a href="/litros/?l=1000000000&v=cisterna">33.333 camiones cisterna</a></b> de
          agua, de 30.000 litros cada uno.</li>
        <li><a href="/litros/?l=1000000000">Aproximadamente lo que bebe en todo un año la población
          de Aragón</a> (unos 1,4 millones de personas, a 2 litros al día).</li>
        <li>El <b>consumo doméstico</b> de una ciudad entera: a 128 litros por persona y día (media
          española, <a href="${INE_URL}" target="_blank" rel="noopener">INE</a>), 1 hm³ da para el
          gasto de casa de <b>7,8 millones de personas durante un día</b>.</li>
      </ul>

      <h2>Por qué el hectómetro cúbico es la unidad de los embalses</h2>
      <p>
        La capacidad total de embalse en España ronda los <b>${SPAIN_RESERVOIR_CAPACITY_HM3.toLocaleString('es-ES')} hm³</b>
        (según el <a href="${MITECO_URL}" target="_blank" rel="noopener">Boletín Hidrológico</a>
        del MITECO). El embalse más grande es el de <b><a href="${SERENA_URL}" target="_blank" rel="noopener">La
        Serena</a></b> (Badajoz, sobre el río Zújar), con capacidad para <b>3.220 hm³</b>: él solo
        podría llenar más de <b>1,2 millones de piscinas olímpicas</b>. Manejar el agua de un país
        en litros sería absurdo (demasiados ceros), así que se usa el hm³, que redondea a cifras
        manejables: un embalse mediano guarda unas decenas de hm³; uno grande, cientos.
      </p>

      <h2>Cómo leer «los embalses están al 60 %»</h2>
      <p>
        Cuando oyes que los embalses están «al 60 %», significa que entre todos guardan el 60 % de
        su capacidad: unos <b>33.600 hm³</b> de los ${SPAIN_RESERVOIR_CAPACITY_HM3.toLocaleString('es-ES')} posibles. Por eso los
        veranos de sequía la cifra baja y salta a los titulares —los mismos años en los que
        <a href="/hectareas-quemadas-incendios-espana/">arden más hectáreas en incendios</a>—, y un
        otoño lluvioso puede sumar varios hm³ en una sola semana. Ese porcentaje resume, en una
        unidad que nadie ve pero todos citan, cuánta agua le queda al país.
      </p>

      <h2>Preguntas frecuentes</h2>
      <dl class="faq">
        <dt>¿Cuántos litros tiene un hectómetro cúbico?</dt>
        <dd>Un hectómetro cúbico son <b>1.000 millones de litros</b> (1.000.000 de metros cúbicos),
          el agua que cabe en unas <a href="/litros/?l=1&u=hm3">400 piscinas olímpicas</a>.</dd>

        <dt>¿Cuánto es un hm³ en metros cúbicos?</dt>
        <dd>Un hm³ es 1.000.000 de metros cúbicos: el volumen de un cubo de 100 metros de lado
          (100 × 100 × 100).</dd>

        <dt>¿Cuánta agua pueden embalsar los pantanos de España?</dt>
        <dd>La capacidad total ronda los ${SPAIN_RESERVOIR_CAPACITY_HM3.toLocaleString('es-ES')} hm³. El mayor embalse es el de La Serena
          (Badajoz), que por sí solo puede almacenar 3.220 hm³.</dd>

        <dt>¿Qué significa que un embalse está al 50 %?</dt>
        <dd>Que guarda la mitad de su capacidad. A escala nacional, «al 50 %» serían unos
          28.000 hm³ de los ${SPAIN_RESERVOIR_CAPACITY_HM3.toLocaleString('es-ES')} que caben en todos los embalses del país.</dd>
      </dl>
      <p>
        ¿Quieres visualizar otras cantidades de agua? Prueba la
        <a href="/litros/">herramienta de litros</a>, mira cuánto es
        <a href="/cuantos-litros-piscina-olimpica/">una piscina olímpica</a> o cuánto son
        <a href="/100000-litros/">100.000 litros</a>. Y si lo tuyo son las superficies o las
        distancias, tienes el <a href="/">Hectareómetro</a> y la herramienta de
        <a href="/distancias/">distancias</a>.
      </p>`;
  return {
    section: 'litros', lang: 'es', key: 'hectometro-cubico', l: 1000000000,
    family: 'litros', published: '2026-07-20', modified: '2026-07-20',
    slug: 'cuanto-es-un-hectometro-cubico',
    path: '/cuanto-es-un-hectometro-cubico/',
    title: '¿Cuánto es un hectómetro cúbico? La unidad de los embalses, explicada | Hectareómetro',
    description: 'Un hectómetro cúbico (hm³) son 1.000 millones de litros: 1.000.000 m³, un cubo de 100 metros de lado o 400 piscinas olímpicas. La unidad de los embalses, explicada y dibujada.',
    h1: '¿Cuánto es un hectómetro cúbico (hm³)?',
    intro,
    question: '¿Cuánto es un hectómetro cúbico?',
    answer: 'Un hectómetro cúbico (hm³) son 1.000 millones de litros, es decir, 1.000.000 de metros cúbicos: el volumen de un cubo de 100 metros de lado, equivalente a unas 400 piscinas olímpicas. Es la unidad con la que se mide el agua de los embalses.',
    faqs: [
      { q: '¿Cuántos litros tiene un hectómetro cúbico?', a: 'Un hectómetro cúbico son 1.000 millones de litros (1.000.000 de metros cúbicos), el agua que cabe en unas 400 piscinas olímpicas.' },
      { q: '¿Cuánto es un hm³ en metros cúbicos?', a: 'Un hm³ es 1.000.000 de metros cúbicos: el volumen de un cubo de 100 metros de lado (100 × 100 × 100).' },
      { q: '¿Cuánta agua pueden embalsar los pantanos de España?', a: 'La capacidad total ronda los 56.000 hm³. El mayor embalse es el de La Serena (Badajoz), que por sí solo puede almacenar 3.220 hm³.' },
      { q: '¿Qué significa que un embalse está al 50 %?', a: 'Que guarda la mitad de su capacidad. A escala nacional, «al 50 %» serían unos 28.000 hm³ de los 56.000 que caben en todos los embalses del país.' },
    ],
    linkLabel: '¿Cuánto es un hectómetro cúbico?',
  };
}

// ¿Cuántos litros tiene un camión cisterna? Spanish-only editorial
// (es + x-default). The embedded tool is preset to the site's canonical tanker,
// 30,000 L, which the pictogram draws as 200 bathtubs with the phrase «lo que
// beben 15.000 personas en un día» — the copy matches both.
// Data validated 2026-08-05 (web):
// · Capacities by type (Nieves Energía, sector blog): small 5,000-10,000 L,
//   medium 15,000-20,000 L, large 30,000-40,000 L (articulated tractor +
//   tank semi-trailer); the most common hydrocarbon tankers in Spain and
//   Europe hold 32,000-36,000 L, split into 4-8 compartments (ADR).
//   Drinking-water tanks on rigid trucks: ~6,000-24,000 L (frenoscamino.com).
// · Weight, not volume, is the real limit: water is 1 kg/L, so 30,000 L = 30 t.
//   Maximum authorised mass for an articulated set in Spain went from 40 to
//   44 t on 2025-10-23 (BOE, July 2025), with tankers phased in from January
//   2026 (aupatrans.com). Diesel is ~0.835 kg/L, so 36,000 L of diesel ≈ 30 t
//   — that is why fuel tankers carry more litres than water tankers.
// · Real 2026 drought case: Karrantza (Bizkaia, 2,715 inhabitants) receives
//   250 m³ = 250,000 L of water a day, Monday to Friday, trucked from the
//   Zalla reservoir of the Consorcio de Aguas Bilbao-Bizkaia (eldiario.es,
//   August 2026) → ~8 tankers of 30,000 L a day, ~92 L per inhabitant a day.
// Sources: https://nievesenergia.com/blog/transporte-combustible/capacidad-tanques-camiones-cisterna/ ·
// https://aupatrans.com/44-toneladas/ ·
// https://www.eldiario.es/euskadi/camiones-cisterna-paliar-sequia-karrantza-recibira-mes-250-000-litros-agua-dia-lunes-viernes_1_13424347.html
const TANKER_LITERS = 30000;

function tankerTruckArticle() {
  const INE_URL = 'https://www.ine.es/dyngs/INEbase/operacion.htm?c=Estadistica_C&cid=1254736176834&menu=ultiDatos&idp=1254735976602';
  const CAPACITY_URL = 'https://nievesenergia.com/blog/transporte-combustible/capacidad-tanques-camiones-cisterna/';
  const MASS_URL = 'https://aupatrans.com/44-toneladas/';
  const KARRANTZA_URL = 'https://www.eldiario.es/euskadi/camiones-cisterna-paliar-sequia-karrantza-recibira-mes-250-000-litros-agua-dia-lunes-viernes_1_13424347.html';
  const intro = `      <p>
        Un <b>camión cisterna</b> lleva, según el tipo, entre <b>10.000 y 40.000 litros</b>. El
        valor que se usa como referencia cuando se habla de agua es de
        <b><a href="/litros/?l=30000">30.000 litros</a></b>, y esa es la cantidad que dibuja el
        mapa de arriba: <b>200 bañeras</b> llenas, o lo que <b>beben 15.000 personas en un día</b>.
        Cambia la referencia con el selector «Ver» para verlo en vasos, en botellas o en piscinas.
      </p>
      <p>
        Los camiones pequeños de reparto urbano se quedan en 5.000-10.000 litros; los grandes
        conjuntos articulados (tractora + cisterna de semirremolque) llegan a 30.000-40.000. En
        España, las cisternas de hidrocarburos más habituales rondan los <b>32.000-36.000
        litros</b>, repartidos en <b>entre 4 y 8 compartimentos</b> independientes para poder
        entregar distintos productos y evitar que la carga se mueva
        (<a href="${CAPACITY_URL}" target="_blank" rel="noopener">datos del sector</a>).
      </p>

      <h2>Capacidad de un camión cisterna, por tipos</h2>
      <table class="equiv-table">
        <thead><tr><th>Tipo de cisterna</th><th>Capacidad habitual</th></tr></thead>
        <tbody>
          <tr><td>Pequeña, reparto urbano o rural</td><td>5.000 – 10.000 litros</td></tr>
          <tr><td>Camión rígido (4x2, 6x4, 8x4)</td><td>10.000 – 24.000 litros</td></tr>
          <tr><td>Conjunto articulado (tractora + semirremolque)</td><td>30.000 – 40.000 litros</td></tr>
          <tr><td>Cisterna de hidrocarburos típica en España</td><td>32.000 – 36.000 litros</td></tr>
          <tr><td>Referencia de agua de esta web</td><td><a href="/litros/?l=30000">30.000 litros</a></td></tr>
        </tbody>
      </table>

      <h2>El límite no es el volumen: es el peso</h2>
      <p>
        ¿Por qué no se fabrican cisternas de agua de 60.000 litros, si el espacio daría? Porque el
        agua pesa: <b>un litro de agua es un kilo</b>, así que <b>30.000 litros son 30
        toneladas</b> —<a href="/kilos/?k=30000">míralas dibujadas</a>— solo de carga, sin contar
        el camión. Y la <b>masa máxima autorizada</b> de un conjunto articulado en España pasó de
        <b>40 a 44 toneladas</b> en octubre de 2025, con las cisternas incorporadas desde enero de
        2026 (<a href="${MASS_URL}" target="_blank" rel="noopener">reforma publicada en el BOE</a>).
        Descontada la tara del conjunto, unas 15 toneladas, la carga útil se queda en el entorno de
        las 25-29 toneladas: de ahí los 30.000 litros.
      </p>
      <p>
        Ese mismo cálculo explica una curiosidad: las cisternas de <b>combustible</b> llevan más
        litros que las de agua. El gasóleo pesa unos <b>0,835 kg por litro</b>, así que
        <b>36.000 litros de gasóleo son también unas 30 toneladas</b>. Mismo peso, un 20 % más de
        volumen.
      </p>

      <h2>¿A cuánta gente abastece un camión cisterna?</h2>
      <p>Pincha en cualquier cifra para verla dibujada arriba a escala:</p>
      <ul class="examples-list">
        <li><b><a href="/litros/?l=30000&v=persona">15.000 personas</a></b> tienen agua para beber
          un día entero (a 2 litros por persona).</li>
        <li>Un camión cubre el <b>consumo doméstico completo</b> —ducha, cisterna del váter,
          lavadora, cocina— de
          <b><a href="/litros/?l=30000&v=hogar">234 personas durante un día</a></b>, a los 128
          litros por habitante y día de media española
          (<a href="${INE_URL}" target="_blank" rel="noopener">INE</a>). Dicho de otra forma: el
          gasto de casa de una sola persona durante más de siete meses.</li>
        <li>Son <b><a href="/litros/?l=30000&v=banera">200 bañeras</a></b> llenas de 150 litros.</li>
      </ul>
      <p>
        No es un cálculo teórico: en los veranos de sequía hay pueblos que viven de los camiones.
        En <b>agosto de 2026</b>, la localidad vizcaína de <b>Karrantza</b> (2.715 habitantes)
        recibe <b>250.000 litros de agua al día</b> de lunes a viernes en camiones cisterna desde el
        depósito de Zalla (<a href="${KARRANTZA_URL}" target="_blank" rel="noopener">eldiario.es</a>).
        Eso son unos <b>8 camiones de 30.000 litros cada día</b>, es decir <b>92 litros por
        habitante y día</b>: por debajo de la media española de 128, porque el agua traída en camión
        se destina a lo imprescindible.
      </p>

      <h2>¿Cuántos camiones cisterna hacen falta para…?</h2>
      <p>
        Aquí es donde la unidad se vuelve útil: el camión cisterna es una buena regla mental para
        cantidades grandes de agua.
      </p>
      <table class="equiv-table">
        <thead><tr><th>Para llenar…</th><th>Camiones de 30.000 litros</th></tr></thead>
        <tbody>
          <tr><td><a href="/cuantos-litros-piscina-olimpica/">Una piscina olímpica</a> (2,5 millones de litros)</td><td><a href="/litros/?l=2500000&v=cisterna">83 camiones</a></td></tr>
          <tr><td><a href="/100000-litros/">100.000 litros</a></td><td>algo más de 3 camiones</td></tr>
          <tr><td>Una piscina particular de 50.000 litros</td><td>menos de 2 camiones</td></tr>
          <tr><td><a href="/cuanto-es-un-hectometro-cubico/">Un hectómetro cúbico</a> (1.000 millones de litros)</td><td><a href="/litros/?l=1000000000&v=cisterna">33.333 camiones</a></td></tr>
        </tbody>
      </table>
      <p>
        Puesto en fila —un camión articulado mide unos 16,5 metros—, los 33.333 camiones que llenan
        un solo hectómetro cúbico formarían una caravana de
        <b><a href="/distancias/?d=550&u=km&lat=40.4168&lon=-3.7038&z=6">550 kilómetros</a></b>: más
        que la distancia en línea recta entre
        <a href="/distancias/?d=505&u=km&lat=40.4168&lon=-3.7038&z=6">Madrid y Barcelona</a>. Por eso
        el agua de los embalses se mide en hm³ y no en camiones.
      </p>

      <h2>Preguntas frecuentes</h2>
      <dl class="faq">
        <dt>¿Cuántos litros tiene un camión cisterna?</dt>
        <dd>Entre 10.000 y 40.000 litros según el tipo. La referencia habitual para el agua son
          <a href="/litros/?l=30000">30.000 litros</a>; las cisternas de combustible más comunes en
          España llevan entre 32.000 y 36.000 litros.</dd>

        <dt>¿Cuánto pesa un camión cisterna lleno de agua?</dt>
        <dd>Como un litro de agua pesa un kilo, 30.000 litros son <a href="/kilos/?k=30000">30
          toneladas</a> solo de carga. Sumada la tara del conjunto (unas 15 toneladas), se roza la
          masa máxima autorizada, que en España es de 44 toneladas para vehículos articulados.</dd>

        <dt>¿Por qué las cisternas de combustible llevan más litros que las de agua?</dt>
        <dd>Porque el gasóleo pesa menos: unos 0,835 kg por litro frente al kilo por litro del agua.
          Con el mismo límite de peso caben unos 36.000 litros de gasóleo donde solo entrarían
          30.000 de agua.</dd>

        <dt>¿Para cuánta gente da el agua de un camión cisterna?</dt>
        <dd>Un camión de 30.000 litros da agua de beber a unas 15.000 personas durante un día, o
          cubre el consumo doméstico completo (128 litros por persona y día, media del INE) de
          234 personas durante un día.</dd>

        <dt>¿Cuántos camiones cisterna llenan una piscina olímpica?</dt>
        <dd>Unos <a href="/litros/?l=2500000&v=cisterna">83 camiones</a> de 30.000 litros, porque
          una <a href="/cuantos-litros-piscina-olimpica/">piscina olímpica</a> contiene 2,5 millones
          de litros.</dd>
      </dl>
      <p>
        ¿Quieres visualizar otras cantidades de agua? Prueba la
        <a href="/litros/">herramienta de litros</a>, mira cuánto es
        <a href="/cuantos-litros-piscina-olimpica/">una piscina olímpica</a> o cuánto es
        <a href="/cuanto-es-un-hectometro-cubico/">un hectómetro cúbico</a>. Y si lo tuyo son las
        superficies o los pesos, tienes el <a href="/">Hectareómetro</a> y la
        <a href="/kilos/">herramienta de kilos</a>.
      </p>`;
  return {
    section: 'litros', lang: 'es', key: 'camion-cisterna', l: TANKER_LITERS,
    family: 'litros', published: '2026-08-02', modified: '2026-08-02',
    slug: 'cuantos-litros-tiene-un-camion-cisterna',
    path: '/cuantos-litros-tiene-un-camion-cisterna/',
    title: '¿Cuántos litros lleva un camión cisterna? | Hectareómetro',
    description: 'Un camión cisterna lleva entre 10.000 y 40.000 litros; la referencia del agua son 30.000 litros (30 toneladas). Capacidades por tipo, por qué manda el peso y a cuánta gente abastece.',
    h1: '¿Cuántos litros de agua caben en un camión cisterna?',
    intro,
    question: '¿Cuántos litros tiene un camión cisterna?',
    answer: 'Un camión cisterna lleva entre 10.000 y 40.000 litros según el tipo. La referencia habitual para el agua son 30.000 litros, que pesan 30 toneladas; las cisternas de hidrocarburos más comunes en España llevan entre 32.000 y 36.000 litros.',
    faqs: [
      { q: '¿Cuántos litros tiene un camión cisterna?', a: 'Entre 10.000 y 40.000 litros según el tipo. La referencia habitual para el agua son 30.000 litros; las cisternas de combustible más comunes en España llevan entre 32.000 y 36.000 litros.' },
      { q: '¿Cuánto pesa un camión cisterna lleno de agua?', a: 'Como un litro de agua pesa un kilo, 30.000 litros son 30 toneladas solo de carga. Sumada la tara del conjunto (unas 15 toneladas), se roza la masa máxima autorizada, que en España es de 44 toneladas para vehículos articulados.' },
      { q: '¿Por qué las cisternas de combustible llevan más litros que las de agua?', a: 'Porque el gasóleo pesa menos: unos 0,835 kg por litro frente al kilo por litro del agua. Con el mismo límite de peso caben unos 36.000 litros de gasóleo donde solo entrarían 30.000 de agua.' },
      { q: '¿Para cuánta gente da el agua de un camión cisterna?', a: 'Un camión de 30.000 litros da agua de beber a unas 15.000 personas durante un día, o cubre el consumo doméstico completo (128 litros por persona y día, media del INE) de 234 personas durante un día.' },
      { q: '¿Cuántos camiones cisterna llenan una piscina olímpica?', a: 'Unos 83 camiones de 30.000 litros, porque una piscina olímpica contiene 2,5 millones de litros.' },
    ],
    linkLabel: '¿Cuántos litros lleva un camión cisterna?',
  };
}

// ¿Cuántos litros tiene una bañera? Bilingual (bath vs shower is universal).
// The embedded tool is preset to the site's canonical bathtub, 150 L, which the
// pictogram draws as «≈ 75 personas bebiendo durante un día» — the copy matches.
// Data validated 2026-08-07 (web):
// · Manufacturer capacities, Roca technical sheets (roca.es, "Capacidad (l)"):
//   Contesa steel 150×70 → 153 L; Contesa steel 170×70 → 183 L (interior
//   1,525 × 575 × 395 mm); Vythos acrylic two-seater 170×75 → 208 L; Easy
//   acrylic 170×75 → 215 L.
// · The 170×70 interior bounding box is 1.525 × 0.575 × 0.395 = 346 L, so the
//   declared 183 L is only ~53 % of it: a tub is not a box (sloped backrest,
//   narrower bottom, water stops at the overflow). Computed here, not copied.
// · Displacement: human density ≈ 1 kg/L, so a 70 kg body pushes up ~70 L.
// · Shower flow rates span the whole range in the sources — 10-12 L/min
//   (Geberit), up to 20 L/min (Fundación Aquae), 6-9 L/min for a low-flow head
//   — hence the article gives a crossover TABLE plus a way to measure your own
//   instead of one bogus number. Bottle test: L/min = 90 / seconds to fill a
//   1.5 L bottle.
// · EN side: EPA WaterSense says a shower uses 10-25 gallons and "a bath takes
//   up to 70 gallons"; the federal showerhead cap is 2.5 gpm (Energy Policy Act
//   of 1992) and WaterSense-labelled heads ≤ 2.0 gpm, "nearly 40 gallons per
//   day" for the average family's showering — which is exactly one 150 L bath.
// · Heating: 1 kWh raises 860 L by 1 °C, so 150 L from 15 to 40 °C = 4.4 kWh.
// Sources: https://www.roca.es/productos/banera-acero-rectangular-235860..0 ·
// https://www.epa.gov/watersense/showerheads ·
// https://19january2017snapshot.epa.gov/www3/watersense/kids/showerpower.html ·
// https://www.geberit.es/productos-para-el-bano/inspiracion/consejos-y-trucos/ahorrar-agua-en-el-bano/ ·
// https://www.fundacionaquae.org/cuanta-agua-consume-la-ducha-minuto/
const BATHTUB_LITERS = 150;
// Roca catalogue capacities, in litres, for the by-size table.
const TUB_150x70 = 153;
const TUB_170x70 = 183;
const TUB_170x75_BIPLAZA = 208;
const TUB_170x75_ACRYLIC = 215;
// Interior of the 170×70 Contesa, in metres, for the bounding-box calculation.
const TUB_INTERIOR = { l: 1.525, w: 0.575, h: 0.395 };
// Body volume displaced by an average adult, in litres (≈ 1 kg/L).
const BODY_DISPLACEMENT_L = 70;
// Shower flow rates for the crossover table, in litres per minute.
const SHOWER_FLOWS = [6, 9, 12, 15, 20];
// A moderate bath: filled to about two thirds, not to the overflow.
const MODERATE_BATH_L = 100;

const BATHTUB_ALTERNATES = {
  es: '/cuantos-litros-tiene-una-banera/',
  en: '/en/how-many-litres-in-a-bathtub/',
};

function bathtubArticle(lang) {
  const es = lang === 'es';
  const grpLocale = es ? 'es-ES' : 'en-GB';
  const fmtG = n => n.toLocaleString(grpLocale, { useGrouping: 'always', maximumFractionDigits: 0 });
  const n1 = n => fmt(n, 1, lang);
  const ROCA_URL = 'https://www.roca.es/productos/banera-acero-rectangular-235860..0';
  const INE_URL = 'https://www.ine.es/dyngs/INEbase/operacion.htm?c=Estadistica_C&cid=1254736176834&menu=ultiDatos&idp=1254735976602';
  const GEBERIT_URL = 'https://www.geberit.es/productos-para-el-bano/inspiracion/consejos-y-trucos/ahorrar-agua-en-el-bano/';
  const AQUAE_URL = 'https://www.fundacionaquae.org/cuanta-agua-consume-la-ducha-minuto/';
  const EPA_URL = 'https://www.epa.gov/watersense/showerheads';
  const EPA_KIDS_URL = 'https://19january2017snapshot.epa.gov/www3/watersense/kids/showerpower.html';

  const boxL = Math.round(TUB_INTERIOR.l * TUB_INTERIOR.w * TUB_INTERIOR.h * 1000); // 346
  const boxPct = Math.round((TUB_170x70 / boxL) * 100); // 53
  const drinkDays = BATHTUB_LITERS / litersData.DRINK_L_PER_DAY; // 75
  const householdDay = litersData.HOUSEHOLD_L_PER_PERSON_DAY; // 128
  const yearOfBaths = BATHTUB_LITERS * 365; // 54,750
  const yearOfHousehold = householdDay * 365; // 46,720
  const tanker = Math.round(30000 / BATHTUB_LITERS); // 200
  const perPool = Math.round(POOL_LITERS / BATHTUB_LITERS); // 16,667
  const perHm3 = Math.round(1e9 / BATHTUB_LITERS); // 6,666,667
  const gallons = BATHTUB_LITERS / litersData.GALLON_LITERS; // 39.6
  const waterCost = (BATHTUB_LITERS / 1000) * WATER_PRICE_EUR_M3; // 0.30 €
  // 1 kWh heats 860 L by 1 °C: kWh = litres × ΔT × 4.186 / 3600.
  const heatKwh = (BATHTUB_LITERS * 25 * 4.186) / 3600; // 4.36
  // Spanish crossover table only; the English one is told in gpm (see gpmRows).
  const flowNotes = { 6: ' (cabezal de bajo consumo)', 12: ' (cabezal normal)', 20: ' (cabezal antiguo)' };
  const flowRows = SHOWER_FLOWS.map(q =>
    `          <tr><td>${fmt(q, 0, lang)} litros/minuto${flowNotes[q] || ''}</td><td>${n1(BATHTUB_LITERS / q)} min</td><td>${n1(MODERATE_BATH_L / q)} min</td></tr>`
  ).join('\n');

  if (es) {
    const intro = `      <p>
        Una <b>bañera</b> estándar llena hasta el rebosadero contiene entre <b>150 y 220 litros</b>
        de agua: la clásica de 170 × 70 centímetros que hay en medio país declara
        <b>${TUB_170x70} litros</b> en la ficha del fabricante
        (<a href="${ROCA_URL}" target="_blank" rel="noopener">Roca</a>). Pero el agua que gastas al
        bañarte es menos, unos <b><a href="/litros/?l=150">150 litros</a></b>, porque nadie la llena
        hasta el borde y porque tu propio cuerpo desplaza unos ${BODY_DISPLACEMENT_L} litros. Esos
        150 litros son los que dibuja el pictograma de arriba: <b>${drinkDays} personas bebiendo
        durante un día</b>. Cambia la referencia con el selector «Ver» para verlos en vasos o en
        botellas.
      </p>

      <h2>¿Cuántos litros tiene una bañera, por tamaños?</h2>
      <p>
        Los fabricantes publican la capacidad en la ficha técnica de cada modelo, así que no hace
        falta estimarla. Estas son las de cuatro bañeras de catálogo de
        <a href="${ROCA_URL}" target="_blank" rel="noopener">Roca</a>:
      </p>
      <table class="equiv-table">
        <thead><tr><th>Bañera</th><th>Capacidad</th></tr></thead>
        <tbody>
          <tr><td>Acero, 150 × 70 cm</td><td>${TUB_150x70} litros</td></tr>
          <tr><td>Acero, 170 × 70 cm (la más común)</td><td>${TUB_170x70} litros</td></tr>
          <tr><td>Acrílica biplaza, 170 × 75 cm</td><td>${TUB_170x75_BIPLAZA} litros</td></tr>
          <tr><td>Acrílica, 170 × 75 cm</td><td>${TUB_170x75_ACRYLIC} litros</td></tr>
          <tr><td>Referencia de esta web</td><td><a href="/litros/?l=150">150 litros</a></td></tr>
        </tbody>
      </table>

      <h2>Por qué caben menos litros de los que parece</h2>
      <p>
        Si mides una bañera por dentro y la tratas como una caja, la cuenta se dispara. La de
        170 × 70 tiene un hueco interior de <b>1,525 × 0,575 × 0,395 metros</b>, que serían
        <b>${boxL} litros</b>… pero el fabricante declara ${TUB_170x70}: apenas el <b>${boxPct} %</b>.
        Una bañera no es una caja. El respaldo va inclinado, el fondo es más estrecho que el borde,
        las esquinas están redondeadas y el agua deja de subir en el rebosadero, unos centímetros
        por debajo del filo. De ahí que casi todo el mundo sobreestime cuánta agua cabe.
      </p>

      <h2>El agua que gastas no es la capacidad de la bañera</h2>
      <p>
        Hay una segunda razón, y es de Arquímedes: <b>tú también ocupas sitio</b>. El cuerpo humano
        tiene prácticamente la densidad del agua (un kilo por litro), así que una persona de
        ${BODY_DISPLACEMENT_L} kilos desplaza unos <b>${BODY_DISPLACEMENT_L} litros</b>. Al meterte,
        el nivel sube el equivalente a esos ${BODY_DISPLACEMENT_L} litros que <i>no</i> has tenido
        que abrir del grifo. Por eso un baño normal —agua hasta la cintura, contigo dentro— gasta
        del orden de <b><a href="/litros/?l=100">100</a> a <a href="/litros/?l=150">150 litros</a></b>
        aunque la bañera admita ${TUB_170x75_ACRYLIC}.
      </p>
      <p>
        Y como un litro de agua pesa un kilo, esos 150 litros son también
        <b><a href="/kilos/?k=150">150 kilos</a></b> de agua apoyados en el suelo de tu baño,
        más tu peso.
      </p>

      <h2>¿Gasta más un baño o una ducha?</h2>
      <p>
        La respuesta honesta es: <b>depende del caudal de tu ducha y de lo que tardes</b>, y por eso
        las cifras que circulan no coinciden. Las fuentes van de los
        <a href="${GEBERIT_URL}" target="_blank" rel="noopener">10-12 litros por minuto</a> de un
        cabezal normal a los <a href="${AQUAE_URL}" target="_blank" rel="noopener">20 litros por
        minuto</a> de uno antiguo, y bajan a 6-9 con un cabezal de bajo consumo. Con esos números,
        estos son los <b>minutos de ducha que equivalen a un baño</b>:
      </p>
      <table class="equiv-table">
        <thead><tr><th>Caudal de la ducha</th><th>= baño de 150 litros</th><th>= baño de 100 litros</th></tr></thead>
        <tbody>
${flowRows}
        </tbody>
      </table>
      <p>
        Traducido: con un cabezal de bajo consumo la ducha gana casi siempre, porque tendrías que
        estar <b>25 minutos</b> debajo para igualar un baño. Con una ducha vieja de 20 litros por
        minuto, en cambio, <b>a los siete minutos y medio ya has gastado la bañera entera</b>. La
        ducha no ahorra por ser ducha: ahorra por ser corta y por el cabezal.
      </p>

      <h2>Mide el caudal de tu ducha en diez segundos</h2>
      <p>
        No hace falta creerse ninguna media. Coge una <b>botella de litro y medio</b>, ponla bajo la
        ducha abierta del todo y cronometra lo que tarda en llenarse. El caudal sale de una división:
      </p>
      <p style="text-align:center"><b>litros por minuto = 90 ÷ segundos que tarda la botella</b></p>
      <p>
        Si tarda 6 segundos, tu ducha son 15 litros por minuto; si tarda 9, son 10. Con un cubo de
        10 litros la fórmula es <b>600 ÷ segundos</b>. Una vez sabes tu caudal, la tabla de arriba
        deja de ser una estimación y pasa a ser tu número.
      </p>

      <h2>Una bañera, en cosas que sí te imaginas</h2>
      <p>Pincha en cualquier cifra para verla dibujada arriba a escala:</p>
      <ul class="examples-list">
        <li>Es lo que <b><a href="/litros/?l=150">bebe una persona en ${drinkDays} días</a></b>, a
          dos litros al día.</li>
        <li>Es algo más que <b>todo el consumo doméstico de una persona en un día</b> en España:
          <a href="/litros/?l=128">${householdDay} litros</a> entre ducha, cisterna, lavadora y
          cocina (<a href="${INE_URL}" target="_blank" rel="noopener">INE</a>). Un solo baño gasta
          el agua de un día entero de casa.</li>
        <li>En un <a href="/cuantos-litros-tiene-un-camion-cisterna/">camión cisterna</a> caben
          <b><a href="/litros/?l=30000&v=banera">${tanker} bañeras</a></b>.</li>
        <li>En una <a href="/cuantos-litros-piscina-olimpica/">piscina olímpica</a>,
          <b><a href="/litros/?l=2500000&v=banera">${fmtG(perPool)} bañeras</a></b>; en un
          <a href="/cuanto-es-un-hectometro-cubico/">hectómetro cúbico</a>, ${fmtG(perHm3)}.</li>
        <li>En galones estadounidenses, unos <b>${n1(gallons)} galones</b>.</li>
      </ul>
      <p>
        El dato que mejor coloca la cifra es el anual. <b>Bañarte todos los días</b> son
        <b><a href="/litros/?l=54750">${fmtG(yearOfBaths)} litros al año</a></b>, más que
        los ${fmtG(yearOfHousehold)} litros que consume en casa un español medio en todo el año
        contando absolutamente todo. Dicho de otra forma: bañarse a diario gasta más agua que todo
        lo demás que haces en casa junto.
      </p>

      <h2>¿Cuánto cuesta llenar una bañera?</h2>
      <p>
        Poco, si hablamos del agua: a <b>${fmt(WATER_PRICE_EUR_M3, 2, lang)} €/m³</b> de media en
        España, los 150 litros de un baño cuestan <b>${fmt(waterCost, 2, lang)} €</b>. Treinta
        céntimos.
      </p>
      <p>
        Lo caro es <b>calentarla</b>. Subir 150 litros de los 15 °C que salen del grifo a los 40 °C
        de un baño necesita unos <b>${n1(heatKwh)} kWh</b> —un kilovatio-hora calienta 860 litros un
        grado—, y eso cuesta varias veces más que el agua, se caliente con gas o con electricidad. La
        cuenta, por si quieres hacerla con tu temperatura: <b>kWh = litros × grados a subir ÷ 860</b>.
        Ahí está el verdadero coste de un baño, y también su huella de carbono.
      </p>

      <h2>Preguntas frecuentes</h2>
      <dl class="faq">
        <dt>¿Cuántos litros tiene una bañera?</dt>
        <dd>Una bañera estándar de 170 × 70 cm declara <b>${TUB_170x70} litros</b> de capacidad, y
          los modelos más grandes llegan a ${TUB_170x75_ACRYLIC}. Un baño real gasta menos, del
          orden de <a href="/litros/?l=150">150 litros</a>, porque no se llena hasta el borde y el
          cuerpo desplaza unos ${BODY_DISPLACEMENT_L} litros.</dd>

        <dt>¿Gasta más agua un baño o una ducha?</dt>
        <dd>Depende del caudal. Con un cabezal de bajo consumo (6 litros por minuto) harían falta
          25 minutos de ducha para igualar un baño de 150 litros; con uno antiguo de 20 litros por
          minuto bastan 7 minutos y medio. La ducha ahorra si es corta y el cabezal es eficiente.</dd>

        <dt>¿Cuántos litros gasta una ducha de 5 minutos?</dt>
        <dd>Entre 30 y 100 litros según el cabezal: 30 con uno de bajo consumo de 6 litros por
          minuto, unos 60 con uno normal de 12 y hasta 100 con uno antiguo de 20. Puedes medir el
          tuyo cronometrando cuánto tarda en llenarse una botella de litro y medio: litros por
          minuto = 90 ÷ segundos.</dd>

        <dt>¿Cuánto pesa una bañera llena de agua?</dt>
        <dd>Un litro de agua pesa un kilo, así que 150 litros son <a href="/kilos/?k=150">150
          kilos</a> de agua, y una bañera llena hasta el rebosadero con ${TUB_170x70} litros pesa
          ${TUB_170x70} kilos más la propia bañera y la persona que se baña.</dd>

        <dt>¿Cuánto cuesta llenar una bañera?</dt>
        <dd>Unos ${fmt(waterCost, 2, lang)} € de agua a ${fmt(WATER_PRICE_EUR_M3, 2, lang)} €/m³, el
          precio medio en España. Calentarla es lo caro: pasar 150 litros de 15 a 40 °C necesita
          unos ${n1(heatKwh)} kWh de gas o electricidad.</dd>
      </dl>
      <p>
        ¿Quieres visualizar otras cantidades de agua? Prueba la
        <a href="/litros/">herramienta de litros</a>, mira cuánto lleva un
        <a href="/cuantos-litros-tiene-un-camion-cisterna/">camión cisterna</a>, cuánto es
        <a href="/cuantos-litros-piscina-olimpica/">una piscina olímpica</a> o cuánto es
        <a href="/cuanto-es-un-hectometro-cubico/">un hectómetro cúbico</a>. Y si lo tuyo son las
        superficies o los pesos, tienes el <a href="/">Hectareómetro</a> y la
        <a href="/kilos/">herramienta de kilos</a>.
      </p>`;
    return {
      section: 'litros', lang: 'es', key: 'banera', l: BATHTUB_LITERS,
      family: 'litros', published: '2026-08-07', modified: '2026-08-07',
      slug: 'cuantos-litros-tiene-una-banera',
      path: BATHTUB_ALTERNATES.es, alternates: BATHTUB_ALTERNATES,
      title: '¿Cuántos litros tiene una bañera? Baño vs ducha, con números | Hectareómetro',
      description: 'Una bañera de 170 × 70 cm declara 183 litros y un baño real gasta unos 150. Capacidades por tamaño, cuántos minutos de ducha equivalen a un baño y cómo medir el caudal de la tuya.',
      h1: '¿Cuántos litros de agua caben en una bañera?',
      intro,
      question: '¿Cuántos litros tiene una bañera?',
      answer: 'Una bañera estándar de 170 × 70 cm declara 183 litros de capacidad y los modelos grandes llegan a 215. Un baño real gasta menos, unos 150 litros, porque no se llena hasta el borde y el cuerpo desplaza unos 70 litros.',
      faqs: [
        { q: '¿Cuántos litros tiene una bañera?', a: `Una bañera estándar de 170 × 70 cm declara ${TUB_170x70} litros de capacidad, y los modelos más grandes llegan a ${TUB_170x75_ACRYLIC}. Un baño real gasta menos, del orden de 150 litros, porque no se llena hasta el borde y el cuerpo desplaza unos ${BODY_DISPLACEMENT_L} litros.` },
        { q: '¿Gasta más agua un baño o una ducha?', a: 'Depende del caudal. Con un cabezal de bajo consumo (6 litros por minuto) harían falta 25 minutos de ducha para igualar un baño de 150 litros; con uno antiguo de 20 litros por minuto bastan 7 minutos y medio. La ducha ahorra si es corta y el cabezal es eficiente.' },
        { q: '¿Cuántos litros gasta una ducha de 5 minutos?', a: 'Entre 30 y 100 litros según el cabezal: 30 con uno de bajo consumo de 6 litros por minuto, unos 60 con uno normal de 12 y hasta 100 con uno antiguo de 20. Puedes medir el tuyo cronometrando cuánto tarda en llenarse una botella de litro y medio: litros por minuto = 90 ÷ segundos.' },
        { q: '¿Cuánto pesa una bañera llena de agua?', a: `Un litro de agua pesa un kilo, así que 150 litros son 150 kilos de agua, y una bañera llena hasta el rebosadero con ${TUB_170x70} litros pesa ${TUB_170x70} kilos más la propia bañera y la persona que se baña.` },
        { q: '¿Cuánto cuesta llenar una bañera?', a: `Unos ${fmt(waterCost, 2, lang)} € de agua a ${fmt(WATER_PRICE_EUR_M3, 2, lang)} €/m³, el precio medio en España. Calentarla es lo caro: pasar 150 litros de 15 a 40 °C necesita unos ${n1(heatKwh)} kWh de gas o electricidad.` },
      ],
      linkLabel: '¿Cuántos litros tiene una bañera?',
    };
  }

  // English. Same skeleton, but the shower crossover is told in US terms:
  // 2.5 gpm is the federal cap, 2.0 gpm the WaterSense limit, and EPA's "nearly
  // 40 gallons a day" of family showering is exactly one 150 L / 40 gal bath.
  const gpmRows = [
    { gpm: 1.5, note: ' (efficient head)' },
    { gpm: 2.0, note: ' (WaterSense limit)' },
    { gpm: 2.5, note: ' (US federal maximum)' },
  ].map(r =>
    `          <tr><td>${fmt(r.gpm, 1, lang)} gpm${r.note} = ${fmt(r.gpm * litersData.GALLON_LITERS, 1, lang)} litres/min</td><td>${n1(gallons / r.gpm)} min</td><td>${n1((MODERATE_BATH_L / litersData.GALLON_LITERS) / r.gpm)} min</td></tr>`
  ).join('\n');

  const intro = `      <p>
        A standard <b>bathtub</b> filled to the overflow holds between <b>150 and 220 litres</b>
        (40 to 58 US gallons) of water: the common 170 × 70 cm tub is rated at
        <b>${TUB_170x70} litres</b> — ${n1(TUB_170x70 / litersData.GALLON_LITERS)} gallons — on the
        manufacturer's spec sheet (<a href="${ROCA_URL}" target="_blank" rel="noopener">Roca</a>).
        The water you actually use for a bath is less, around
        <b><a href="/en/liters/?l=150&u=l">150 litres</a></b> or ${n1(gallons)} gallons, because
        nobody fills a tub to the brim and because your own body displaces about
        ${BODY_DISPLACEMENT_L} litres. That is what the pictogram above draws:
        <b>${drinkDays} people drinking for a day</b>. Use the "Show" selector to see it in glasses
        or bottles instead.
      </p>

      <h2>How many litres is a bathtub, by size?</h2>
      <p>
        Manufacturers publish the capacity on every model's spec sheet, so there is no need to
        estimate it. These are four catalogue tubs from
        <a href="${ROCA_URL}" target="_blank" rel="noopener">Roca</a>:
      </p>
      <table class="equiv-table">
        <thead><tr><th>Bathtub</th><th>Capacity</th></tr></thead>
        <tbody>
          <tr><td>Steel, 150 × 70 cm</td><td>${TUB_150x70} litres (${n1(TUB_150x70 / litersData.GALLON_LITERS)} gal)</td></tr>
          <tr><td>Steel, 170 × 70 cm (the common one)</td><td>${TUB_170x70} litres (${n1(TUB_170x70 / litersData.GALLON_LITERS)} gal)</td></tr>
          <tr><td>Acrylic two-seater, 170 × 75 cm</td><td>${TUB_170x75_BIPLAZA} litres (${n1(TUB_170x75_BIPLAZA / litersData.GALLON_LITERS)} gal)</td></tr>
          <tr><td>Acrylic, 170 × 75 cm</td><td>${TUB_170x75_ACRYLIC} litres (${n1(TUB_170x75_ACRYLIC / litersData.GALLON_LITERS)} gal)</td></tr>
          <tr><td>This site's reference</td><td><a href="/en/liters/?l=150&u=l">150 litres</a> (${n1(gallons)} gal)</td></tr>
        </tbody>
      </table>
      <p>
        Big soaking and freestanding tubs go further: the US Environmental Protection Agency puts a
        full bath at <a href="${EPA_KIDS_URL}" target="_blank" rel="noopener">up to 70 gallons</a>
        (265 litres) against 10 to 25 gallons for a shower.
      </p>

      <h2>Why a tub holds less than it looks</h2>
      <p>
        Measure a bathtub inside and treat it as a box and the number runs away from you. The
        170 × 70 tub has an interior of <b>1.525 × 0.575 × 0.395 metres</b>, which would be
        <b>${boxL} litres</b>… yet the maker rates it at ${TUB_170x70}: only <b>${boxPct} %</b> of
        that. A tub is not a box. The backrest slopes, the bottom is narrower than the rim, the
        corners are rounded, and the water stops rising at the overflow, a few centimetres below the
        edge. That is why almost everybody overestimates how much water fits.
      </p>

      <h2>The water you use is not the tub's capacity</h2>
      <p>
        There is a second reason, and it is Archimedes: <b>you take up room too</b>. The human body
        is almost exactly as dense as water (one kilo per litre), so a ${BODY_DISPLACEMENT_L} kg
        (155 lb) person displaces about <b>${BODY_DISPLACEMENT_L} litres</b>, roughly 18 gallons.
        Getting in raises the level by that much water you never had to run from the tap. So a
        normal bath — water at waist height, with you in it — uses on the order of
        <b><a href="/en/liters/?l=100&u=l">100</a> to
        <a href="/en/liters/?l=150&u=l">150 litres</a></b> even in a tub rated for
        ${TUB_170x75_ACRYLIC}.
      </p>
      <p>
        And since a litre of water weighs a kilo, those 150 litres are also
        <b><a href="/en/kilos/?k=150&u=kg">150 kilos</a></b> (330 lb) of water resting on your
        bathroom floor, plus your own weight.
      </p>

      <h2>Does a bath or a shower use more water?</h2>
      <p>
        The honest answer is: <b>it depends on your showerhead and how long you take</b>. In the US
        the federal cap has been <b>2.5 gallons per minute</b> since the Energy Policy Act of 1992,
        and <a href="${EPA_URL}" target="_blank" rel="noopener">WaterSense-labelled heads</a> use no
        more than 2.0 gpm. Here is how many <b>minutes of shower equal one bath</b>:
      </p>
      <table class="equiv-table">
        <thead><tr><th>Shower flow</th><th>= 150 L / ${n1(gallons)} gal bath</th><th>= 100 L / ${n1(MODERATE_BATH_L / litersData.GALLON_LITERS)} gal bath</th></tr></thead>
        <tbody>
${gpmRows}
        </tbody>
      </table>
      <p>
        In other words, with a standard 2.5 gpm head you would have to stand under it for
        <b>${n1(gallons / 2.5)} minutes</b> to match a single bath — and with an efficient one, for
        ${n1(gallons / 1.5)}. That is why the shower almost always wins in the US, and why EPA can
        say the average family uses <a href="${EPA_URL}" target="_blank" rel="noopener">nearly 40
        gallons a day</a> showering: the whole family's showers add up to about one bath.
      </p>

      <h2>Measure your shower in ten seconds</h2>
      <p>
        You do not have to trust any average. Put a <b>one-gallon jug</b> under the shower running
        full and time how long it takes to fill:
      </p>
      <p style="text-align:center"><b>gallons per minute = 60 ÷ seconds to fill the jug</b></p>
      <p>
        If it fills in 24 seconds, your shower is 2.5 gpm; in 30 seconds, 2.0. With a 1.5-litre
        bottle the formula is <b>litres per minute = 90 ÷ seconds</b>. Once you know your flow, the
        table above stops being an estimate and becomes your number.
      </p>

      <h2>A bathtub, in things you can picture</h2>
      <p>Click any figure to see it drawn to scale above:</p>
      <ul class="examples-list">
        <li>It is what <b><a href="/en/liters/?l=150&u=l">one person drinks in ${drinkDays}
          days</a></b>, at two litres a day.</li>
        <li>It is slightly more than <b>one person's entire household water use for a day</b>:
          <a href="/en/liters/?l=128&u=l">${householdDay} litres</a> covering showers, toilet,
          laundry and cooking (<a href="${INE_URL}" target="_blank" rel="noopener">Spanish national
          statistics office</a>). A single bath spends a whole day of home water.</li>
        <li>A <a href="/en/liters/?l=30000&u=l&v=banera">tanker truck</a> holds <b>${tanker}
          bathtubs</b>.</li>
        <li>An <a href="/en/how-many-litres-in-an-olympic-swimming-pool/">Olympic swimming pool</a>
          holds <b><a href="/en/liters/?l=2500000&u=l&v=banera">${fmtG(perPool)} bathtubs</a></b>;
          a cubic hectometre, ${fmtG(perHm3)}.</li>
      </ul>
      <p>
        The figure that really lands is the yearly one. <b>Bathing every day</b> comes to
        <b><a href="/en/liters/?l=54750&u=l">${fmtG(yearOfBaths)} litres a year</a></b>
        (${fmtG(Math.round(yearOfBaths / litersData.GALLON_LITERS))} gallons), more than the
        ${fmtG(yearOfHousehold)} litres an average person uses at home in a whole year for
        everything else combined. Put another way: bathing daily uses more water than everything
        else you do at home put together.
      </p>

      <h2>What does a bath cost?</h2>
      <p>
        Not much, if you mean the water: at about €${fmt(WATER_PRICE_EUR_M3, 2, lang)} per cubic
        metre — Spain's average, the reference this site uses — the 150 litres of a bath cost
        €${fmt(waterCost, 2, lang)}. Thirty cents.
      </p>
      <p>
        The expensive part is <b>heating it</b>. Taking 150 litres from the 15 °C (59 °F) that comes
        out of the tap to a 40 °C (104 °F) bath needs about <b>${n1(heatKwh)} kWh</b> — one
        kilowatt-hour heats 860 litres by one degree — which costs several times the water itself,
        on gas or on electricity. The formula, if you want to run it at your own temperature:
        <b>kWh = litres × degrees of rise ÷ 860</b>. That is the real cost of a bath, and its
        carbon footprint too.
      </p>

      <h2>Frequently asked questions</h2>
      <dl class="faq">
        <dt>How many litres are in a bathtub?</dt>
        <dd>A standard 170 × 70 cm bathtub is rated at <b>${TUB_170x70} litres</b>
          (${n1(TUB_170x70 / litersData.GALLON_LITERS)} US gallons), and larger models reach
          ${TUB_170x75_ACRYLIC}. A real bath uses less, around
          <a href="/en/liters/?l=150&u=l">150 litres</a>, because nobody fills to the brim and your
          body displaces about ${BODY_DISPLACEMENT_L} litres.</dd>

        <dt>How many gallons are in a bathtub?</dt>
        <dd>About ${n1(TUB_170x70 / litersData.GALLON_LITERS)} US gallons for a standard tub filled
          to the overflow, and ${n1(gallons)} gallons for a typical bath. EPA puts a big full tub at
          up to 70 gallons.</dd>

        <dt>Does a bath or a shower use more water?</dt>
        <dd>It depends on the flow. With a standard 2.5 gpm showerhead you would need about
          ${n1(gallons / 2.5)} minutes to match a ${n1(gallons)}-gallon bath; with an efficient
          1.5 gpm head, ${n1(gallons / 1.5)} minutes. A shower saves water when it is short and the
          head is efficient, not just because it is a shower.</dd>

        <dt>How much water does a 5-minute shower use?</dt>
        <dd>Between 7.5 and 12.5 US gallons (28 to 47 litres) at 1.5 to 2.5 gallons per minute. You
          can measure your own by timing a one-gallon jug under the shower: gallons per minute =
          60 ÷ seconds.</dd>

        <dt>How much does a bathtub of water weigh?</dt>
        <dd>A litre of water weighs a kilo, so 150 litres are
          <a href="/en/kilos/?k=150&u=kg">150 kilos</a> (330 lb) of water, and a tub filled to the
          overflow with ${TUB_170x70} litres weighs ${TUB_170x70} kilos plus the tub itself and the
          person in it.</dd>
      </dl>
      <p>
        Want to visualize other amounts of water? Try the
        <a href="/en/liters/">liters tool</a>, or see how much
        <a href="/en/how-many-litres-in-an-olympic-swimming-pool/">an Olympic swimming pool</a>
        holds. And if you are after areas or weights, there is the
        <a href="/en/">Hectareometer</a> and the <a href="/en/kilos/">kilos tool</a>.
      </p>`;
  return {
    section: 'litros', lang: 'en', key: 'banera', l: BATHTUB_LITERS,
    family: 'litros', published: '2026-08-07', modified: '2026-08-07',
    slug: 'how-many-litres-in-a-bathtub',
    path: BATHTUB_ALTERNATES.en, alternates: BATHTUB_ALTERNATES,
    title: 'How many litres (and gallons) are in a bathtub? Bath vs shower | Hectareometer',
    description: 'A standard 170 × 70 cm bathtub is rated at 183 litres (48 gallons) and a real bath uses about 150. Capacities by size, how many minutes of shower equal a bath, and how to measure your own.',
    h1: 'How many litres of water are in a bathtub?',
    intro,
    question: 'How many litres are in a bathtub?',
    answer: 'A standard 170 × 70 cm bathtub is rated at 183 litres (48 US gallons) of capacity and larger models reach 215. A real bath uses less, about 150 litres or 40 gallons, because nobody fills a tub to the brim and the body displaces around 70 litres.',
    faqs: [
      { q: 'How many litres are in a bathtub?', a: `A standard 170 × 70 cm bathtub is rated at ${TUB_170x70} litres (${n1(TUB_170x70 / litersData.GALLON_LITERS)} US gallons), and larger models reach ${TUB_170x75_ACRYLIC}. A real bath uses less, around 150 litres, because nobody fills to the brim and your body displaces about ${BODY_DISPLACEMENT_L} litres.` },
      { q: 'How many gallons are in a bathtub?', a: `About ${n1(TUB_170x70 / litersData.GALLON_LITERS)} US gallons for a standard tub filled to the overflow, and ${n1(gallons)} gallons for a typical bath. EPA puts a big full tub at up to 70 gallons.` },
      { q: 'Does a bath or a shower use more water?', a: `It depends on the flow. With a standard 2.5 gpm showerhead you would need about ${n1(gallons / 2.5)} minutes to match a ${n1(gallons)}-gallon bath; with an efficient 1.5 gpm head, ${n1(gallons / 1.5)} minutes. A shower saves water when it is short and the head is efficient, not just because it is a shower.` },
      { q: 'How much water does a 5-minute shower use?', a: 'Between 7.5 and 12.5 US gallons (28 to 47 litres) at 1.5 to 2.5 gallons per minute. You can measure your own by timing a one-gallon jug under the shower: gallons per minute = 60 ÷ seconds.' },
      { q: 'How much does a bathtub of water weigh?', a: `A litre of water weighs a kilo, so 150 litres are 150 kilos (330 lb) of water, and a tub filled to the overflow with ${TUB_170x70} litres weighs ${TUB_170x70} kilos plus the tub itself and the person in it.` },
    ],
    linkLabel: 'How many litres are in a bathtub?',
  };
}

// ¿Cuántos litros de agua consume una persona al día? Editorial es-only
// (es + x-default): el esqueleto son los datos del INE y el reparto por
// comunidades, así que es una pieza centrada en España (norma de mirrors).
//
// Datos validados 2026-08-14 (web):
// · Consumo doméstico España: 128 litros por habitante y día, dato de 2024 de
//   la Estadística sobre el Suministro y Saneamiento del Agua del INE,
//   publicada el 2 de julio de 2026 (igual que en 2022). Coste unitario total
//   2,02 €/m³ = 1,09 de suministro + 0,93 de saneamiento (+5,2 %). Extremos por
//   comunidad: Cantabria 186 L/hab/día, País Vasco 79. Pérdidas reales de la
//   red (fugas y averías): 14,6 % del agua suministrada = 624 hm³.
//   https://ine.es/dyngs/Prensa/ESSA2024.htm
// · Ingesta de agua: la Autoridad Europea de Seguridad Alimentaria (EFSA, 2010)
//   fija ingestas adecuadas de 2,0 L/día en mujeres y 2,5 L/día en hombres,
//   pero son de AGUA TOTAL — incluye la de los alimentos y todas las bebidas—
//   y para temperatura y actividad moderadas. El "2 litros de agua al día" es
//   una simplificación: parte ya viene en la comida.
//   https://www.efsa.europa.eu/en/efsajournal/pub/1459
// · Huella hídrica: 1.385 m³ por persona y año de media mundial (unos 3.800
//   litros al día), Mekonnen y Hoekstra / Water Footprint Network. Productos:
//   ternera 15.415 L/kg, taza de café ~132 L, camiseta de algodón 2.700 L.
//   https://www.waterfootprint.org/resources/multimediahub/Hoekstra-Mekonnen-2012-WaterFootprint-of-Humanity.pdf
//
// Cuentas hechas aquí: 128 × 365 = 46.720 L/año = 46,72 m³ → 94 € al año a
// 2,02 €/m³; 46.720 ÷ 2 = 64 años bebiendo; 624 hm³ ÷ (128 × 365) = 13,4
// millones de personas durante un año, el 27 % de todo el consumo doméstico
// español (48,6 M hab × 128 L × 365 = 2.271 hm³); una taza de café al día son
// 48.180 L al año, MÁS que los 46.720 que salen de los grifos de casa.
const DAILY_WATER = {
  drink: 2,
  household: 128,
  footprint: 3800,
  leaksHm3: 624,
  leaksPct: 14.6,
  maxRegion: { name: 'Cantabria', l: 186 },
  minRegion: { name: 'País Vasco', l: 79 },
  pricePerM3: 2.02,
};

function dailyWaterArticle() {
  const w = DAILY_WATER;
  const INE_URL = 'https://ine.es/dyngs/Prensa/ESSA2024.htm';
  const EFSA_URL = 'https://www.efsa.europa.eu/en/efsajournal/pub/1459';
  const WFN_URL = 'https://www.waterfootprint.org/resources/multimediahub/Hoekstra-Mekonnen-2012-WaterFootprint-of-Humanity.pdf';
  const year = w.household * 365;              // 46.720 L
  const yearLabel = fmt(year, 0);
  const costYear = fmt((year / 1000) * w.pricePerM3, 0);   // 94 €
  const drinkYears = Math.round(year / w.drink / 365);      // 64 años
  const leaksPeople = ((w.leaksHm3 * 1e9) / year / 1e6).toFixed(1).replace('.', ',');
  const coffeeYear = fmt(132 * 365, 0);        // 48.180 L
  const intro = `      <p>
        <b>Depende de a qué llames «consumir»</b>, y ahí está todo el lío. Hay tres números
        distintos rondando por ahí, se confunden constantemente y no se parecen en nada: bebemos
        unos <b><a href="/litros/?l=2">2 litros al día</a></b>, gastamos en casa
        <b><a href="/litros/?l=128">128</a></b> y, contando el agua que hizo falta para producir lo
        que comemos y vestimos, arrastramos unos <b><a href="/litros/?l=3800">3.800</a></b>. El
        primero y el último se llevan un factor de <b>1.900</b>.
      </p>
      <p>
        El dibujo de arriba son esos 128 litros, el consumo doméstico medio en España: la
        herramienta los pinta como <b>64 personas bebiendo durante un día</b>. Eso es exactamente lo
        que significa la cifra — lo que tú gastas en casa en una jornada da de beber a 64 personas.
      </p>

      <h2>Los tres números que nunca son el mismo</h2>
      <table class="equiv-table">
        <thead><tr><th>Qué mide</th><th>Al día</th><th>Al año</th><th>De dónde sale</th></tr></thead>
        <tbody>
          <tr><td>Lo que <b>bebes</b></td><td><a href="/litros/?l=2">2 L</a></td><td>730 L</td><td>EFSA (ingesta adecuada)</td></tr>
          <tr><td>Lo que <b>gastas en casa</b></td><td><a href="/litros/?l=128">128 L</a></td><td><a href="/litros/?l=46720">${yearLabel} L</a></td><td>INE 2024</td></tr>
          <tr><td>Tu <b>huella hídrica</b></td><td><a href="/litros/?l=3800">3.800 L</a></td><td>1.385 m³</td><td>Water Footprint Network</td></tr>
        </tbody>
      </table>
      <p>
        Fíjate en la segunda fila: <b>lo que sale de tus grifos en un año es lo que una persona bebe
        en ${drinkYears} años</b>. La herramienta lo redondea a «toda una vida» porque su escalón más
        alto son 80 años, pero la cuenta exacta es esa: ${yearLabel} litros ÷ 2 al día.
      </p>

      <h2>2 litros al día: el número que casi todo el mundo cita mal</h2>
      <p>
        La <a href="${EFSA_URL}" target="_blank" rel="noopener">Autoridad Europea de Seguridad
        Alimentaria</a> fija la ingesta adecuada en <b>2,0 litros al día para las mujeres y 2,5 para
        los hombres</b>. Pero hay una letra pequeña que se cae siempre al citarlo: esas cifras son de
        <b>agua total</b>, e incluyen la que viene en los alimentos y en todas las bebidas —café,
        leche, sopa, fruta—, no solo la del vaso. Y valen para temperatura y actividad moderadas: con
        calor o ejercicio, suben.
      </p>
      <p>
        Así que lo de «hay que beber ocho vasos de agua al día» no es exactamente lo que dice la
        recomendación. Una parte se la come, literalmente. Aun así, 2 litros de agua bebida al día es
        la referencia que usa el Hectareómetro para sus equivalencias, y en un año son
        <a href="/litros/?l=730">730 litros</a>: menos de <a href="/500-litros/">medio metro cúbico</a>.
      </p>

      <h2>128 litros: lo que de verdad sale de tus grifos</h2>
      <p>
        Este es el número serio, y lo publica el INE en su
        <a href="${INE_URL}" target="_blank" rel="noopener">Estadística sobre el Suministro y
        Saneamiento del Agua</a>: <b>${w.household} litros por habitante y día</b> en los hogares
        españoles, dato de 2024 publicado en julio de 2026 e idéntico al de 2022. Incluye ducha,
        cisterna, lavadora, cocina, limpieza y el grifo que dejas corriendo mientras te cepillas.
      </p>
      <p>
        Al año son <b><a href="/litros/?l=46720">${yearLabel} litros</a></b> por persona, unos
        <b>46,7 metros cúbicos</b>. A los <b>${String(w.pricePerM3).replace('.', ',')} €/m³</b> que
        cuesta de media el agua en España (1,09 € de suministro más 0,93 € de saneamiento), eso es
        alrededor de <b>${costYear} euros al año</b> por persona. Es de las facturas más baratas de
        la casa, y probablemente por eso nadie mira el contador.
      </p>
      <h3>Y depende mucho de dónde vivas</h3>
      <p>
        La media nacional esconde una diferencia enorme. En <b>${w.maxRegion.name}</b> se gastan
        <b><a href="/litros/?l=186">${w.maxRegion.l} litros</a></b> por habitante y día; en el
        <b>${w.minRegion.name}</b>, <b><a href="/litros/?l=79">${w.minRegion.l}</a></b>. Son
        <b>2,4 veces más</b> en un extremo que en el otro, dentro del mismo país. Pesa el clima, el
        tipo de vivienda (los jardines y las piscinas se notan), la antigüedad de las redes y lo que
        cuesta el metro cúbico en cada sitio.
      </p>

      <h2>Los 624 hectómetros cúbicos que se pierden por el camino</h2>
      <p>
        Aquí está el dato que más nos ha sorprendido de la estadística. Del agua que entra en las
        redes de distribución españolas, el <b>${String(w.leaksPct).replace('.', ',')} %</b> no llega
        a ningún grifo: se pierde en <b>fugas y averías</b>. En 2024 fueron
        <b><a href="/litros/?l=624&u=hm3">${w.leaksHm3} hectómetros cúbicos</a></b>.
      </p>
      <p>
        Un <a href="/cuanto-es-un-hectometro-cubico/">hectómetro cúbico</a> son mil millones de
        litros, así que hablamos de <b>624.000 millones de litros</b> perdidos en un año. Con eso se
        abastecería a <b>${leaksPeople} millones de personas</b> durante un año entero al ritmo de
        128 litros diarios: cerca de una cuarta parte de España. Dicho de otro modo, las fugas
        equivalen al <b>27 %</b> de todo lo que consumen los hogares españoles juntos.
      </p>
      <p>
        Merece la pena tenerlo en la cabeza cuando llega el verano y las campañas piden cerrar el
        grifo al enjabonarse. Está bien cerrarlo —abajo van los números—, pero el agujero más grande
        de la cuenta no está en tu ducha.
      </p>

      <h2>3.800 litros: el agua que no ves</h2>
      <p>
        El tercer número es de otra liga. La <b>huella hídrica</b> cuenta toda el agua que hizo falta
        para producir lo que consumes: el riego del cereal que comió la vaca, el algodón de tu
        camiseta, el grano de tu café. Según el trabajo de Mekonnen y Hoekstra para la
        <a href="${WFN_URL}" target="_blank" rel="noopener">Water Footprint Network</a>, la media
        mundial es de <b>1.385 m³ por persona y año</b>: unos <b>3.800 litros al día</b>, casi
        <b>30 veces</b> el consumo doméstico.
      </p>
      <table class="equiv-table">
        <thead><tr><th>Producto</th><th>Agua que hizo falta</th><th>En días de tu consumo doméstico</th></tr></thead>
        <tbody>
          <tr><td>1 kg de ternera</td><td><a href="/litros/?l=15415">15.415 L</a></td><td>120 días</td></tr>
          <tr><td>Un filete de 200 g</td><td>3.083 L</td><td>24 días</td></tr>
          <tr><td>Una camiseta de algodón</td><td><a href="/litros/?l=2700">2.700 L</a></td><td>21 días</td></tr>
          <tr><td>Una taza de café</td><td>132 L</td><td>1 día</td></tr>
        </tbody>
      </table>
      <p>
        La última fila es la que mejor lo resume: <b>una taza de café al día son ${coffeeYear} litros
        al año</b>, más que los ${yearLabel} litros que salen de todos los grifos de tu casa en el
        mismo tiempo. El agua que no ves pesa más que la que pagas.
      </p>

      <h2>Cómo bajar de 128</h2>
      <p>
        Una advertencia honesta antes de los consejos: <b>el reparto del consumo por usos varía
        mucho según la fuente</b>, igual que nos pasó con los caudales de ducha al escribir sobre
        <a href="/cuantos-litros-tiene-una-banera/">las bañeras</a>. Así que aquí no hay porcentajes
        inventados, solo litros que puedes medir tú:
      </p>
      <ul>
        <li><b>La ducha manda.</b> Un cabezal normal echa entre 10 y 12 litros por minuto, y los hay
          de 20. Diez minutos de ducha pueden ser <a href="/litros/?l=120">120 litros</a>: casi tu
          día entero. Con un cabezal eficiente (6-9 L/min) esa misma ducha baja a 60-90.</li>
        <li><b>Mide tu caudal</b> con el truco de la botella: llena una de 1,5 litros y cronometra.
          Litros por minuto = 90 ÷ segundos. Es la cuenta más rentable de este artículo.</li>
        <li><b>Un baño en bañera</b> son unos <a href="/litros/?l=150">150 litros</a>, más de lo que
          gastas en todo un día normal.</li>
        <li><b>Riegos y piscinas</b> son lo que dispara las medias regionales. Llenar una piscina
          pequeña de 8 × 4 y 1,4 m son <a href="/litros/?l=45000">45.000 litros</a>: tu consumo
          doméstico de casi un año.</li>
      </ul>
      <p>
        Y por poner la escala en su sitio: si toda España bajara un litro por persona y día,
        ahorraríamos unos <a href="/litros/?l=18&u=hm3">18 hectómetros cúbicos</a> al año. Las fugas
        de la red se llevan 624.
      </p>

      <h2>Preguntas frecuentes</h2>
      <dl class="faq">
        <dt>¿Cuántos litros de agua consume una persona al día?</dt>
        <dd>En España, <b><a href="/litros/?l=128">128 litros por habitante y día</a></b> de consumo
          doméstico (INE, dato de 2024), que no hay que confundir con los 2 litros que se beben ni
          con los 3.800 de la huella hídrica, que incluye el agua usada para producir lo que comemos
          y vestimos.</dd>

        <dt>¿Cuánta agua hay que beber al día?</dt>
        <dd>La EFSA fija la ingesta adecuada en 2,0 litros diarios para las mujeres y 2,5 para los
          hombres, pero de agua total: incluye la que viene en los alimentos y en el resto de
          bebidas, no solo la del vaso. Con calor o ejercicio hace falta más.</dd>

        <dt>¿Cuánta agua consume una persona al año?</dt>
        <dd>Unos <a href="/litros/?l=46720">${yearLabel} litros</a> de consumo doméstico (46,7 m³),
          lo que una persona tarda ${drinkYears} años en beberse. Cuestan alrededor de
          ${costYear} euros al año a los ${String(w.pricePerM3).replace('.', ',')} €/m³ de media
          española.</dd>

        <dt>¿En qué comunidad se gasta más agua?</dt>
        <dd>En ${w.maxRegion.name}, con ${w.maxRegion.l} litros por habitante y día, frente a los
          ${w.minRegion.l} del ${w.minRegion.name}, que es la que menos gasta: 2,4 veces de
          diferencia (INE, 2024).</dd>

        <dt>¿Cuánta agua se pierde en fugas en España?</dt>
        <dd>El ${String(w.leaksPct).replace('.', ',')} % del agua suministrada a las redes de
          distribución, ${w.leaksHm3} hectómetros cúbicos en 2024: 624.000 millones de litros, con
          los que se abastecería a ${leaksPeople} millones de personas durante un año.</dd>

        <dt>¿Qué es la huella hídrica?</dt>
        <dd>Toda el agua que hizo falta para producir lo que consumes, no solo la que te llega por la
          tubería. La media mundial son 1.385 m³ por persona y año, unos 3.800 litros diarios. Un
          kilo de ternera lleva 15.415 litros detrás y una camiseta de algodón, 2.700.</dd>
      </dl>
      <p>
        ¿Quieres seguir con el agua? Mira <a href="/cuanto-es-un-hectometro-cubico/">cuánto es un
        hectómetro cúbico</a>, <a href="/cuantos-litros-tiene-una-banera/">cuántos litros tiene una
        bañera</a> o <a href="/cuantos-litros-piscina-olimpica/">cuántos una piscina olímpica</a>. Y
        si quieres dibujar tu propia cifra, tienes la
        <a href="/litros/">herramienta de litros</a>.
      </p>`;
  return {
    section: 'litros', lang: 'es', key: 'consumo-diario', l: w.household,
    family: 'litros', published: '2026-08-14', modified: '2026-08-14',
    slug: 'cuantos-litros-consume-una-persona-al-dia',
    path: '/cuantos-litros-consume-una-persona-al-dia/',
    title: '¿Cuántos litros de agua consume una persona al día? Beber vs gastar | Hectareómetro',
    description: 'Bebemos 2 litros al día, gastamos 128 en casa (INE) y arrastramos 3.800 de huella hídrica. Los tres números explicados, el reparto por comunidades y los 624 hm³ que se pierden en fugas.',
    h1: '¿Cuánta agua consume una persona al día?',
    intro,
    question: '¿Cuántos litros de agua consume una persona al día?',
    answer: `En España el consumo doméstico medio es de ${w.household} litros por habitante y día (INE, dato de 2024), que no hay que confundir con los 2 litros que se beben ni con los 3.800 litros de la huella hídrica, que incluye el agua usada para producir lo que comemos y vestimos.`,
    faqs: [
      { q: '¿Cuántos litros de agua consume una persona al día?', a: `En España, ${w.household} litros por habitante y día de consumo doméstico (INE, dato de 2024), que no hay que confundir con los 2 litros que se beben ni con los 3.800 de la huella hídrica, que incluye el agua usada para producir lo que comemos y vestimos.` },
      { q: '¿Cuánta agua hay que beber al día?', a: 'La EFSA fija la ingesta adecuada en 2,0 litros diarios para las mujeres y 2,5 para los hombres, pero de agua total: incluye la que viene en los alimentos y en el resto de bebidas, no solo la del vaso. Con calor o ejercicio hace falta más.' },
      { q: '¿Cuánta agua consume una persona al año?', a: `Unos ${yearLabel} litros de consumo doméstico (46,7 m³), lo que una persona tarda ${drinkYears} años en beberse. Cuestan alrededor de ${costYear} euros al año a los ${String(w.pricePerM3).replace('.', ',')} €/m³ de media española.` },
      { q: '¿En qué comunidad se gasta más agua?', a: `En ${w.maxRegion.name}, con ${w.maxRegion.l} litros por habitante y día, frente a los ${w.minRegion.l} del ${w.minRegion.name}, que es la que menos gasta: 2,4 veces de diferencia (INE, 2024).` },
      { q: '¿Cuánta agua se pierde en fugas en España?', a: `El ${String(w.leaksPct).replace('.', ',')} % del agua suministrada a las redes de distribución, ${w.leaksHm3} hectómetros cúbicos en 2024: 624.000 millones de litros, con los que se abastecería a ${leaksPeople} millones de personas durante un año.` },
      { q: '¿Qué es la huella hídrica?', a: 'Toda el agua que hizo falta para producir lo que consumes, no solo la que te llega por la tubería. La media mundial son 1.385 m³ por persona y año, unos 3.800 litros diarios. Un kilo de ternera lleva 15.415 litros detrás y una camiseta de algodón, 2.700.' },
    ],
    linkLabel: '¿Cuánta agua consume una persona al día?',
  };
}

const LITER_ARTICLES = [
  poolArticle('es'), poolArticle('en'), cubicHectometreArticle(),
  tankerTruckArticle(), bathtubArticle('es'), bathtubArticle('en'),
  dailyWaterArticle(),
];

// ---- editorial distances articles (Spanish-only, map-based) ----------------

// Evergreen distance chips for the related block of distances articles (there
// are no distances landing pages, so we link the tool + a few known-good
// presets that fit their viewport).
function relatedDistanceLinks(lang, currentPath) {
  const es = lang === 'es';
  const chips = es ? [
    ['/unidades-de-distancia/', 'Las unidades de distancia'],
    ['/kilometros-a-millas/', 'Kilómetros a millas'],
    ['/distancias/?d=42.195&u=km&lat=40.4168&lon=-3.7038&z=9', 'Un maratón (42,195 km)'],
    ['/distancias/?d=505&u=km&lat=40.4168&lon=-3.7038&z=6', 'Madrid–Barcelona (505 km)'],
    ['/que-es-una-milla/', '¿Qué es una milla?'],
    ['/origen-del-metro/', 'El origen del metro'],
    ['/de-donde-viene-el-pie/', '¿De dónde viene el pie?'],
    ['/cuanto-es-una-legua/', '¿Cuánto es una legua?'],
    ['/distancias/', 'La herramienta de distancias'],
  ] : [
    ['/en/distance-units/', 'Distance units'],
    ['/en/kilometers-to-miles/', 'Kilometers to miles'],
    ['/en/distances/?d=42.195&u=km&lat=40.4168&lon=-3.7038&z=9', 'A marathon (42.195 km)'],
    ['/en/distances/?d=505&u=km&lat=40.4168&lon=-3.7038&z=6', 'Madrid–Barcelona (505 km)'],
    ['/en/what-is-a-mile/', 'What is a mile?'],
    ['/en/origin-of-the-metre/', 'The origin of the metre'],
    ['/en/where-the-foot-comes-from/', 'Where the foot comes from'],
    ['/en/distances/', 'The distances tool'],
  ];
  return chips
    .filter(([href]) => href !== currentPath)
    .map(([href, label]) => `        <li><a href="${href}">${escapeHtml(label)}</a></li>`).join('\n');
}

// ¿Cuánto son 10.000 pasos? Spanish-only editorial (es + x-default). The
// embedded distances tool is preset to a 7.5 km radius circle over Madrid,
// which is what 10,000 steps come to at a ~0.75 m stride.
// Data validated 2026-07-21 (web): average stride 0.70-0.80 m → 1 km ≈
// 1,300-1,400 steps → 10,000 steps ≈ 7-8 km (7.5 km at 0.75 m). Origin of the
// figure: the "Manpo-kei" (万歩計, "10,000-steps meter") pedometer sold by
// Yamasa in 1965, after the 1964 Tokyo Olympics — a marketing number, not a
// research finding. Current evidence: Lancet Public Health 2025 systematic
// review & dose-response meta-analysis (Ding et al., 57 studies) — ~7,000
// steps/day cut all-cause mortality by ~47% vs 2,000, with benefits levelling
// off around 5,000-7,000 and still improving up to ~12,000.
const STEPS_ALTERNATES = {
  es: '/cuanto-son-10000-pasos/',
  en: '/en/how-far-is-10000-steps/',
};

function tenThousandStepsArticle(lang) {
  const es = lang === 'es';
  const LANCET_URL = 'https://www.thelancet.com/journals/lanpub/article/PIIS2468-2667(25)00164-1/fulltext';
  if (es) {
  const distUrl = '/distancias/?d=7.5&u=km&lat=40.4168&lon=-3.7038&z=11';
  const intro = `      <p>
        <b>10.000 pasos son, más o menos, entre 7 y 8 kilómetros</b> de camino: unos
        <b><a href="${distUrl}">7,5 kilómetros</a></b> si tu zancada mide alrededor de 0,75 metros,
        la media de una persona adulta. El dibujo de arriba muestra ese radio de 7,5 km como un
        círculo con centro en Madrid: arrastra el mapa hasta tu ciudad para ver hasta dónde
        llegarías caminando en línea recta desde tu casa.
      </p>
      <p>
        La cuenta es sencilla: con un <b>paso medio de 0,7 a 0,8 metros</b>, en un kilómetro caben
        entre <b>1.300 y 1.400 pasos</b>. Así que 10.000 pasos rondan los 7-8 km según tu estatura y
        tu ritmo (la gente más alta y más rápida da pasos más largos y, por tanto, menos pasos por
        kilómetro).
      </p>

      <h2>¿De dónde salen los 10.000 pasos?</h2>
      <p>
        Puede que te sorprenda: la cifra de 10.000 pasos <b>no nació de ningún estudio médico</b>,
        sino de una campaña de marketing. En <b>1965</b>, poco después de los Juegos Olímpicos de
        Tokio de 1964, la empresa japonesa Yamasa lanzó uno de los primeros podómetros de bolsillo y
        lo llamó <b>«Manpo-kei»</b> (万歩計), que significa literalmente <b>«medidor de 10.000
        pasos»</b>. Se cuenta que eligieron ese número en parte porque el carácter japonés de
        «10.000» (万) recuerda a una persona caminando, y porque era una cifra redonda, fácil de
        recordar y de vender. El objetivo redondo se quedó grabado y hoy lo llevan de serie relojes y
        móviles de todo el mundo, aunque en su origen no había ciencia detrás.
      </p>

      <h2>¿Cuántos pasos hacen falta de verdad?</h2>
      <p>
        La buena noticia es que <b>no necesitas llegar a 10.000</b> para llevarte casi todo el
        beneficio. La mayor revisión hecha hasta la fecha, publicada en <i>The Lancet Public
        Health</i> en 2025 (<a href="${LANCET_URL}" target="_blank" rel="noopener">un metaanálisis
        de 57 estudios</a>), encontró que caminar unos <b>7.000 pasos al día</b> se asocia a un
        <b>47 % menos de mortalidad</b> frente a quedarse en 2.000, además de menos riesgo de
        enfermedad cardiovascular, diabetes tipo 2, demencia y depresión. El beneficio crece rápido
        hasta los <b>5.000-7.000 pasos</b> y a partir de ahí la curva se aplana: cada 1.000 pasos de
        más siguen sumando algo, pero cada vez menos, hasta unos 12.000. En otras palabras, 10.000
        es una meta estupenda si la alcanzas, pero <b>7.000 ya es un objetivo excelente</b> y mucho
        más realista para la mayoría.
      </p>

      <h2>¿Cuánto se tarda en dar 10.000 pasos?</h2>
      <p>
        A un ritmo de paseo normal (unos 5 km/h), esos 7,5 km se recorren en aproximadamente
        <b>1 hora y media</b>; a un paso más tranquilo puede irse a <b>1 hora y 40 minutos</b>.
        No hace falta hacerlos del tirón: se van sumando a lo largo del día —ir al trabajo, la
        compra, pasear al perro—. En cuanto al gasto energético, 10.000 pasos suponen del orden de
        <b>300 a 500 kcal</b>, según tu peso y el ritmo.
      </p>

      <h2>Cuántos kilómetros son tus pasos</h2>
      <p>Pincha en cualquier distancia para verla dibujada arriba a escala, con centro en Madrid:</p>
      <table class="equiv-table">
        <thead><tr><th>Pasos</th><th>Distancia aproximada</th></tr></thead>
        <tbody>
          <tr><td>1.000 pasos</td><td><a href="/distancias/?d=0.75&u=km&lat=40.4168&lon=-3.7038&z=14">0,75 km</a> (unos 750 m)</td></tr>
          <tr><td>2.500 pasos</td><td><a href="/distancias/?d=1.9&u=km&lat=40.4168&lon=-3.7038&z=13">1,9 km</a></td></tr>
          <tr><td>5.000 pasos</td><td><a href="/distancias/?d=3.75&u=km&lat=40.4168&lon=-3.7038&z=12">3,75 km</a></td></tr>
          <tr><td>7.000 pasos</td><td><a href="/distancias/?d=5.25&u=km&lat=40.4168&lon=-3.7038&z=12">5,25 km</a></td></tr>
          <tr><td>10.000 pasos</td><td><a href="${distUrl}">7,5 km</a></td></tr>
        </tbody>
      </table>
      <p>
        Son distancias en línea recta desde el centro: sirven para hacerte una idea de la magnitud,
        no de la ruta real que seguirías por calles. Cambia el número en la
        <a href="/distancias/">herramienta de distancias</a> para probar la tuya.
      </p>

      <h2>Preguntas frecuentes</h2>
      <dl class="faq">
        <dt>¿Cuántos kilómetros son 10.000 pasos?</dt>
        <dd>Entre 7 y 8 kilómetros, unos <a href="${distUrl}">7,5 km</a> con una zancada media de
          0,75 metros. Depende de tu estatura y tu ritmo.</dd>

        <dt>¿Cuántos pasos hay en un kilómetro?</dt>
        <dd>Entre 1.300 y 1.400 pasos, con un paso medio de 0,7 a 0,8 metros. Cuanto más alto eres,
          más largo es el paso y menos pasos necesitas por kilómetro.</dd>

        <dt>¿De dónde viene lo de los 10.000 pasos?</dt>
        <dd>De una campaña de marketing japonesa de 1965: el podómetro «Manpo-kei» («medidor de
          10.000 pasos») de la empresa Yamasa. Era un número redondo y pegadizo, no una
          recomendación basada en estudios.</dd>

        <dt>¿Hay que hacer 10.000 pasos al día para estar sano?</dt>
        <dd>No es imprescindible. Según un metaanálisis de 2025 en <i>The Lancet Public Health</i>,
          unos 7.000 pasos al día ya reducen la mortalidad en torno a un 47 % frente a 2.000, y el
          beneficio se aplana a partir de los 5.000-7.000 pasos. 10.000 está muy bien, pero 7.000 es
          un objetivo excelente y más realista.</dd>

        <dt>¿Cuánto se tarda en dar 10.000 pasos?</dt>
        <dd>Alrededor de 1 hora y media a ritmo de paseo (5 km/h), o hasta 1 hora y 40 minutos a un
          paso tranquilo. No hace falta hacerlos seguidos: se acumulan a lo largo del día.</dd>
      </dl>
      <p>
        ¿Quieres seguir jugando con distancias? Mira <a href="/distancias/?d=42.195&u=km&lat=40.4168&lon=-3.7038&z=9">cuánto
        mide un maratón</a> o abre la <a href="/distancias/">herramienta de distancias</a> y dibuja
        la tuya. Y si lo tuyo son las superficies, tienes el <a href="/">Hectareómetro</a>.
      </p>`;
  return {
    section: 'distancias', lang: 'es', key: '10000-pasos', ha: 0,
    family: 'distancias', published: '2026-07-21', modified: '2026-07-21',
    slug: 'cuanto-son-10000-pasos',
    path: '/cuanto-son-10000-pasos/',
    dist: 7.5, distUnit: 'km',
    presetExtra: ' var PRESET_ZOOM = 11; var PRESET_LAT = 40.4168; var PRESET_LON = -3.7038;',
    title: '¿Cuántos kilómetros son 10.000 pasos? Míralo en un mapa | Hectareómetro',
    description: '10.000 pasos son unos 7,5 km (entre 7 y 8 km). De dónde viene la cifra, cuántos pasos hacen falta de verdad y cuánto se tarda. Míralo dibujado a escala en un mapa.',
    h1: '¿Cuántos kilómetros son 10.000 pasos?',
    intro,
    question: '¿Cuántos kilómetros son 10.000 pasos?',
    answer: '10.000 pasos son, más o menos, entre 7 y 8 kilómetros: unos 7,5 km con una zancada media de 0,75 metros. En un kilómetro caben entre 1.300 y 1.400 pasos.',
    faqs: [
      { q: '¿Cuántos kilómetros son 10.000 pasos?', a: 'Entre 7 y 8 kilómetros, unos 7,5 km con una zancada media de 0,75 metros. Depende de tu estatura y tu ritmo.' },
      { q: '¿Cuántos pasos hay en un kilómetro?', a: 'Entre 1.300 y 1.400 pasos, con un paso medio de 0,7 a 0,8 metros. Cuanto más alto eres, más largo es el paso y menos pasos necesitas por kilómetro.' },
      { q: '¿De dónde viene lo de los 10.000 pasos?', a: 'De una campaña de marketing japonesa de 1965: el podómetro «Manpo-kei» («medidor de 10.000 pasos») de la empresa Yamasa. Era un número redondo y pegadizo, no una recomendación basada en estudios.' },
      { q: '¿Hay que hacer 10.000 pasos al día para estar sano?', a: 'No es imprescindible. Según un metaanálisis de 2025 en The Lancet Public Health, unos 7.000 pasos al día ya reducen la mortalidad en torno a un 47 % frente a 2.000, y el beneficio se aplana a partir de los 5.000-7.000 pasos. 10.000 está muy bien, pero 7.000 es un objetivo excelente y más realista.' },
      { q: '¿Cuánto se tarda en dar 10.000 pasos?', a: 'Alrededor de 1 hora y media a ritmo de paseo (5 km/h), o hasta 1 hora y 40 minutos a un paso tranquilo. No hace falta hacerlos seguidos: se acumulan a lo largo del día.' },
    ],
    linkLabel: '¿Cuántos kilómetros son 10.000 pasos?',
    alternates: STEPS_ALTERNATES,
  };
  }

  // English mirror (universal topic). Preset centred on London; leads with the
  // km answer and gives the mile equivalent alongside (the en tool defaults to
  // miles, but the article's headline figure is 7.5 km).
  const distUrl = '/en/distances/?d=7.5&u=km&lat=51.5074&lon=-0.1278&z=11';
  const intro = `      <p>
        <b>10,000 steps come to roughly 7 to 8 kilometres</b> of walking: about
        <b><a href="${distUrl}">7.5 km</a></b> — around <b>4.7 miles</b> — if your stride is close to
        0.75 metres, the average for an adult. The drawing above shows that 7.5 km radius as a circle
        centred on London: drag the map to your own city to see how far you would get walking in a
        straight line from your front door.
      </p>
      <p>
        The maths is simple: with an <b>average step of 0.7 to 0.8 metres</b>, a kilometre takes
        between <b>1,300 and 1,400 steps</b> (a mile is roughly 2,000–2,250). So 10,000 steps land
        around 7–8 km depending on your height and pace — taller, faster walkers take longer strides
        and therefore fewer steps per kilometre.
      </p>

      <h2>Where does the 10,000-steps figure come from?</h2>
      <p>
        It may surprise you: the 10,000-steps target <b>did not come from a medical study</b>, but
        from a marketing campaign. In <b>1965</b>, shortly after the 1964 Tokyo Olympics, the
        Japanese company Yamasa launched one of the first pocket pedometers and called it
        <b>"Manpo-kei"</b> (万歩計), which literally means <b>"10,000-steps meter"</b>. The story goes
        that they picked the number partly because the Japanese character for "10,000" (万) looks a
        little like a walking person, and partly because a round figure is easy to remember and to
        sell. The round goal stuck, and today watches and phones the world over ship with it —
        even though there was no science behind it to begin with.
      </p>

      <h2>How many steps do you actually need?</h2>
      <p>
        The good news is that <b>you don't have to reach 10,000</b> to get almost all of the benefit.
        The largest review to date, published in <i>The Lancet Public Health</i> in 2025
        (<a href="${LANCET_URL}" target="_blank" rel="noopener">a meta-analysis of 57 studies</a>),
        found that walking about <b>7,000 steps a day</b> is linked to a <b>47% lower risk of dying
        early</b> compared with 2,000, along with lower risk of cardiovascular disease, type 2
        diabetes, dementia and depression. The benefit rises quickly up to <b>5,000–7,000 steps</b>
        and then flattens out: each extra 1,000 steps still helps, but less and less, up to about
        12,000. In other words, 10,000 is a great goal if you hit it, but <b>7,000 is already an
        excellent, far more realistic target</b> for most people.
      </p>

      <h2>How long does it take to walk 10,000 steps?</h2>
      <p>
        At a normal walking pace (about 5 km/h, or roughly 3 mph), those 7.5 km take approximately
        <b>1 hour and a half</b>; at a gentler pace it can stretch to <b>1 hour 40 minutes</b>. You
        don't have to do them in one go — they add up over the day, from the commute to the shops to
        walking the dog. As for energy, 10,000 steps burn on the order of <b>300 to 500 kcal</b>,
        depending on your weight and pace.
      </p>

      <h2>How far your steps go</h2>
      <p>Click any distance to see it drawn to scale above, centred on London:</p>
      <table class="equiv-table">
        <thead><tr><th>Steps</th><th>Approximate distance</th></tr></thead>
        <tbody>
          <tr><td>1,000 steps</td><td><a href="/en/distances/?d=0.75&u=km&lat=51.5074&lon=-0.1278&z=14">0.75 km</a> (~0.47 mi)</td></tr>
          <tr><td>2,500 steps</td><td><a href="/en/distances/?d=1.9&u=km&lat=51.5074&lon=-0.1278&z=13">1.9 km</a> (~1.2 mi)</td></tr>
          <tr><td>5,000 steps</td><td><a href="/en/distances/?d=3.75&u=km&lat=51.5074&lon=-0.1278&z=12">3.75 km</a> (~2.3 mi)</td></tr>
          <tr><td>7,000 steps</td><td><a href="/en/distances/?d=5.25&u=km&lat=51.5074&lon=-0.1278&z=12">5.25 km</a> (~3.3 mi)</td></tr>
          <tr><td>10,000 steps</td><td><a href="${distUrl}">7.5 km</a> (~4.7 mi)</td></tr>
        </tbody>
      </table>
      <p>
        These are straight-line distances from the centre: they give you a feel for the magnitude,
        not the real route you'd follow along streets. Change the number in the
        <a href="/en/distances/">distances tool</a> to try your own.
      </p>

      <h2>Frequently asked questions</h2>
      <dl class="faq">
        <dt>How many kilometres is 10,000 steps?</dt>
        <dd>Between 7 and 8 kilometres — about <a href="${distUrl}">7.5 km</a> (roughly 4.7 miles)
          with an average stride of 0.75 metres. It depends on your height and pace.</dd>

        <dt>How many steps are there in a kilometre?</dt>
        <dd>Between 1,300 and 1,400 steps, with an average step of 0.7 to 0.8 metres. The taller you
          are, the longer your stride and the fewer steps you need per kilometre (a mile is roughly
          2,000–2,250 steps).</dd>

        <dt>Where does the 10,000-steps idea come from?</dt>
        <dd>From a 1965 Japanese marketing campaign: the "Manpo-kei" ("10,000-steps meter") pedometer
          made by Yamasa. It was a round, catchy number, not a recommendation based on studies.</dd>

        <dt>Do you need 10,000 steps a day to be healthy?</dt>
        <dd>Not necessarily. According to a 2025 meta-analysis in <i>The Lancet Public Health</i>,
          about 7,000 steps a day already cut the risk of dying early by around 47% compared with
          2,000, and the benefit flattens out beyond 5,000–7,000 steps. 10,000 is great, but 7,000
          is an excellent and more realistic target.</dd>

        <dt>How long does it take to walk 10,000 steps?</dt>
        <dd>About 1 hour and a half at a normal walking pace (5 km/h ≈ 3 mph), or up to 1 hour 40
          minutes at a gentle pace. You don't have to do them all at once — they add up over the
          day.</dd>
      </dl>
      <p>
        Want to keep playing with distances? See <a href="/en/distances/?d=42.195&u=km&lat=51.5074&lon=-0.1278&z=9">how
        long a marathon is</a> or open the <a href="/en/distances/">distances tool</a> and draw your
        own. And if areas are more your thing, there is the <a href="/en/">Hectareometer</a>.
      </p>`;
  return {
    section: 'distancias', lang: 'en', key: '10000-pasos', ha: 0,
    family: 'distancias', published: '2026-07-21', modified: '2026-07-21',
    slug: 'how-far-is-10000-steps',
    path: STEPS_ALTERNATES.en, alternates: STEPS_ALTERNATES,
    dist: 7.5, distUnit: 'km',
    presetExtra: ' var PRESET_ZOOM = 11; var PRESET_LAT = 51.5074; var PRESET_LON = -0.1278;',
    title: 'How far is 10,000 steps? In km and miles, on a map | Hectareometer',
    description: '10,000 steps come to about 7.5 km (4.7 miles) — between 7 and 8 km. Where the figure comes from, how many steps you really need and how long it takes. See it drawn to scale on a map.',
    h1: 'How far is 10,000 steps?',
    intro,
    question: 'How many kilometres is 10,000 steps?',
    answer: '10,000 steps come to roughly 7 to 8 kilometres: about 7.5 km (4.7 miles) with an average stride of 0.75 metres. A kilometre takes between 1,300 and 1,400 steps.',
    faqs: [
      { q: 'How many kilometres is 10,000 steps?', a: 'Between 7 and 8 kilometres — about 7.5 km (roughly 4.7 miles) with an average stride of 0.75 metres. It depends on your height and pace.' },
      { q: 'How many steps are there in a kilometre?', a: 'Between 1,300 and 1,400 steps, with an average step of 0.7 to 0.8 metres. The taller you are, the longer your stride and the fewer steps you need per kilometre (a mile is roughly 2,000–2,250 steps).' },
      { q: 'Where does the 10,000-steps idea come from?', a: 'From a 1965 Japanese marketing campaign: the "Manpo-kei" ("10,000-steps meter") pedometer made by Yamasa. It was a round, catchy number, not a recommendation based on studies.' },
      { q: 'Do you need 10,000 steps a day to be healthy?', a: 'Not necessarily. According to a 2025 meta-analysis in The Lancet Public Health, about 7,000 steps a day already cut the risk of dying early by around 47% compared with 2,000, and the benefit flattens out beyond 5,000–7,000 steps. 10,000 is great, but 7,000 is an excellent and more realistic target.' },
      { q: 'How long does it take to walk 10,000 steps?', a: 'About 1 hour and a half at a normal walking pace (5 km/h ≈ 3 mph), or up to 1 hour 40 minutes at a gentle pace. You don\'t have to do them all at once — they add up over the day.' },
    ],
    linkLabel: 'How far is 10,000 steps?',
  };
}

// ¿Cuánto es una milla náutica? Bilingual (universal topic). The embedded
// distances tool is preset to a 1,852 m radius circle: over the bay of
// Santander on es, over the Strait of Dover on en.
// Data validated 2026-07-29 (web): the international nautical mile is exactly
// 1,852 m, adopted by the First International Extraordinary Hydrographic
// Conference (Monaco, 1929); the US adopted it in 1954 and the UK in 1970,
// dropping its Admiralty mile of 6,080 ft = 1,853.184 m. It approximates one
// minute of arc of a meridian: a minute of latitude runs from ~1,843 m at the
// equator to ~1,862 m near the poles (the Earth is not a sphere), so 1,852 is
// a round compromise. 1 knot = 1 nautical mile per hour = 1.852 km/h
// = 0.514 m/s; the name comes from the chip log, whose line carried knots
// every 47 ft 3 in and was timed with a 28-second sandglass. Statute mile =
// 1,609.344 m, so a nautical mile is ~15 % longer (1 nmi = 1.15078 mi) and
// 6,076.12 ft. UNCLOS limits: territorial sea 12 nmi, contiguous zone 24,
// exclusive economic zone 200.
// Sources: https://en.wikipedia.org/wiki/Nautical_mile ·
// https://www.britannica.com/science/nautical-mile ·
// https://oceanservice.noaa.gov/facts/nautical-mile-knot.html ·
// https://en.wikipedia.org/wiki/Chip_log
const NAUTICAL_ALTERNATES = {
  es: '/cuanto-es-una-milla-nautica/',
  en: '/en/how-long-is-a-nautical-mile/',
};

function nauticalMileArticle(lang) {
  const es = lang === 'es';
  const NOAA_URL = 'https://oceanservice.noaa.gov/facts/nautical-mile-knot.html';
  if (es) {
  const distUrl = '/distancias/?d=1852&u=m&lat=43.4623&lon=-3.8099&z=13';
  const dist = (d, z) => `/distancias/?d=${d}&u=km&lat=43.4623&lon=-3.8099&z=${z}`;
  const intro = `      <p>
        <b>Una milla náutica son 1.852 metros exactos</b>: <b><a href="${distUrl}">1,852
        kilómetros</a></b>, o unas <b>1,15 millas terrestres</b>. No es una cifra arbitraria ni un
        redondeo caprichoso: la milla náutica nació midiendo la Tierra, y equivale
        aproximadamente a <b>un minuto de arco de meridiano</b>. El dibujo de arriba muestra ese
        radio de 1.852 metros sobre la bahía de Santander; arrastra el mapa hasta tu costa para
        verla a escala.
      </p>
      <p>
        Con esa definición, la milla náutica es un <b>15 % más larga</b> que
        <a href="/que-es-una-milla/">la milla terrestre</a> de toda la vida (1.609,344 m). Por eso, cuando un barco o un avión hablan de «millas», no son
        las mismas millas que las de una carretera.
      </p>

      <h2>¿Por qué mide 1.852 metros?</h2>
      <p>
        Porque la unidad no se eligió pensando en el metro, sino en el planeta. Una circunferencia
        tiene 360 grados y cada grado se divide en 60 minutos de arco: en total, <b>21.600
        minutos</b>. Si a cada minuto de meridiano le asignamos una milla náutica, la vuelta
        completa a la Tierra por un meridiano mide 21.600 millas náuticas, es decir
        <b>40.003 kilómetros</b>… y el meridiano real mide unos 40.008 km. La aproximación es
        asombrosamente buena.
      </p>
      <p>
        Esa elección tiene una ventaja práctica enorme para navegar: sobre una carta náutica,
        <b>un minuto de latitud es exactamente una milla náutica</b>. Se toma la distancia con el
        compás, se lleva a la escala de latitudes del margen y se lee directamente. Y un grado
        completo de latitud son 60 millas náuticas, es decir <a href="${dist('111.12', 8)}">111,12
        km</a>.
      </p>

      <h2>De la milla del Almirantazgo a los 1.852 metros</h2>
      <p>
        Hasta 1929 no había una milla náutica única: cada país usaba la suya. Los británicos
        navegaban con la <b>milla del Almirantazgo</b>, 6.080 pies (<b>1.853,184 m</b>), y
        Estados Unidos manejaba un valor ligeramente distinto. La <b>Conferencia Hidrográfica
        Internacional Extraordinaria de Mónaco</b>, en <b>1929</b>, zanjó el asunto fijando la
        <b>milla náutica internacional en 1.852 metros exactos</b>. Estados Unidos adoptó la
        definición en <b>1954</b> y el Reino Unido en <b>1970</b>, jubilando su milla del
        Almirantazgo.
      </p>
      <p>
        ¿Por qué 1.852 y no el valor «verdadero»? Porque no hay un único valor verdadero: la Tierra
        no es una esfera perfecta, sino un elipsoide achatado por los polos, así que un minuto de
        latitud mide unos <b>1.843 m en el ecuador</b> y hasta unos <b>1.862 m cerca de los
        polos</b>. Los 1.852 metros son el compromiso redondo que se quedó.
      </p>

      <h2>¿Y qué es un nudo?</h2>
      <p>
        Un <b>nudo</b> es simplemente <b>una milla náutica por hora</b>: 1,852 km/h, o unos
        0,514 metros por segundo (<a href="${NOAA_URL}" target="_blank" rel="noopener">NOAA</a>).
        Ojo con el error clásico: <b>no se dice «nudos por hora»</b>, porque la hora ya va dentro
        del nudo.
      </p>
      <p>
        El nombre viene de cómo se medía la velocidad antes de la electrónica: la <b>corredera de
        barquilla</b>. Se echaba por la popa una tablilla de madera atada a un cabo que llevaba
        <b>nudos cada 47 pies y 3 pulgadas</b> (unos 14,4 m) y se contaban los nudos que se
        soltaban mientras corría un <b>reloj de arena de 28 segundos</b>. Los nudos contados eran,
        directamente, las millas náuticas por hora.
      </p>
      <table class="equiv-table">
        <thead><tr><th>Velocidad</th><th>Equivale a</th><th>Ejemplo típico</th></tr></thead>
        <tbody>
          <tr><td>1 nudo</td><td>1,85 km/h</td><td>una persona paseando muy despacio</td></tr>
          <tr><td>6 nudos</td><td>11,1 km/h</td><td>un velero de crucero</td></tr>
          <tr><td>20 nudos</td><td>37 km/h</td><td>un buque portacontenedores</td></tr>
          <tr><td>30 nudos</td><td>55,6 km/h</td><td>una lancha rápida o una fragata</td></tr>
          <tr><td>480 nudos</td><td>889 km/h</td><td>un avión de línea en crucero</td></tr>
        </tbody>
      </table>

      <h2>Milla náutica, milla terrestre y kilómetro</h2>
      <table class="equiv-table">
        <thead><tr><th>Unidad</th><th>En metros</th><th>En millas náuticas</th></tr></thead>
        <tbody>
          <tr><td>Kilómetro</td><td>1.000 m</td><td>0,54 mn</td></tr>
          <tr><td>Milla terrestre</td><td>1.609,344 m</td><td>0,87 mn</td></tr>
          <tr><td>Milla náutica</td><td>1.852 m</td><td>1 mn</td></tr>
        </tbody>
      </table>
      <p>
        En sentido contrario: una milla náutica son <b>1,15 millas terrestres</b> y
        <b>6.076 pies</b>. Se abrevia <b>M</b> en la marina, <b>NM</b> en aviación y <b>nmi</b> o
        <b>mn</b> en otros contextos.
      </p>

      <h2>Tabla de conversión de millas náuticas</h2>
      <p>Pincha en cualquier distancia para verla dibujada arriba a escala:</p>
      <table class="equiv-table">
        <thead><tr><th>Millas náuticas</th><th>Distancia</th></tr></thead>
        <tbody>
          <tr><td>1 milla náutica</td><td><a href="${distUrl}">1.852 m</a> (1,852 km)</td></tr>
          <tr><td>2 millas náuticas</td><td><a href="${dist('3.704', 12)}">3,7 km</a></td></tr>
          <tr><td>5 millas náuticas</td><td><a href="${dist('9.26', 11)}">9,26 km</a></td></tr>
          <tr><td>10 millas náuticas</td><td><a href="${dist('18.52', 10)}">18,52 km</a></td></tr>
          <tr><td>12 millas náuticas (aguas territoriales)</td><td><a href="${dist('22.224', 10)}">22,2 km</a></td></tr>
          <tr><td>100 millas náuticas</td><td><a href="${dist('185.2', 7)}">185,2 km</a></td></tr>
          <tr><td>200 millas náuticas (zona económica exclusiva)</td><td><a href="${dist('370.4', 6)}">370,4 km</a></td></tr>
        </tbody>
      </table>

      <h2>Dónde te vas a encontrar millas náuticas</h2>
      <p>
        Además de en el mar y en el aire, la milla náutica es la unidad con la que se dibujan las
        fronteras marítimas. El derecho del mar (la Convención de las Naciones Unidas sobre el
        Derecho del Mar) mide desde la costa <b>12 millas náuticas de aguas territoriales</b>
        (unos <a href="${dist('22.224', 10)}">22,2 km</a>), 24 para la zona contigua y
        <b>200 millas náuticas de zona económica exclusiva</b>
        (<a href="${dist('370.4', 6)}">370,4 km</a>): de ahí las famosas «200 millas» de los
        caladeros de pesca.
      </p>
      <p>
        Si lo que quieres es medir una travesía concreta y no un radio, dibújala punto a punto con
        la <a href="/medir-distancias/">herramienta de medir distancias</a>: te da los kilómetros
        de la ruta que tracees sobre el mapa.
      </p>

      <h2>Preguntas frecuentes</h2>
      <dl class="faq">
        <dt>¿Cuántos metros tiene una milla náutica?</dt>
        <dd>Exactamente <a href="${distUrl}">1.852 metros</a>, es decir 1,852 km. Es un valor
          definido por convenio internacional desde 1929, no una medida aproximada.</dd>

        <dt>¿Cuántos kilómetros son una milla náutica?</dt>
        <dd>1,852 km. A la inversa, un kilómetro son 0,54 millas náuticas.</dd>

        <dt>¿Por qué una milla náutica mide 1.852 metros?</dt>
        <dd>Porque equivale aproximadamente a un minuto de arco de meridiano: 21.600 minutos por
          vuelta a la Tierra × 1.852 m dan 40.003 km, casi exactamente el meridiano terrestre. Así,
          en una carta náutica un minuto de latitud es una milla náutica.</dd>

        <dt>¿Qué diferencia hay entre una milla náutica y una milla terrestre?</dt>
        <dd>La milla terrestre mide 1.609,344 m y la náutica 1.852 m: la náutica es un 15 % más
          larga. Una milla náutica equivale a 1,15 millas terrestres.</dd>

        <dt>¿Cuánto es un nudo en kilómetros por hora?</dt>
        <dd>Un nudo es una milla náutica por hora, o sea 1,852 km/h. Un barco a 20 nudos navega a
          unos 37 km/h. No se dice «nudos por hora»: la hora ya está incluida en el nudo.</dd>

        <dt>¿Cuántas millas náuticas son las aguas territoriales?</dt>
        <dd>12 millas náuticas desde la costa, unos 22,2 km. La zona económica exclusiva llega a
          200 millas náuticas, unos 370,4 km.</dd>
      </dl>
      <p>
        ¿Quieres seguir jugando con distancias? Mira <a href="/cuanto-son-10000-pasos/">cuántos
        kilómetros son 10.000 pasos</a> o abre la <a href="/distancias/">herramienta de
        distancias</a> y dibuja la tuya. Y si lo tuyo son las superficies, tienes el
        <a href="/">Hectareómetro</a>.
      </p>`;
  return {
    section: 'distancias', lang: 'es', key: 'milla-nautica', ha: 0,
    family: 'distancias', published: '2026-07-29', modified: '2026-09-04',
    slug: 'cuanto-es-una-milla-nautica',
    path: NAUTICAL_ALTERNATES.es, alternates: NAUTICAL_ALTERNATES,
    dist: 1852, distUnit: 'm',
    presetExtra: ' var PRESET_ZOOM = 13; var PRESET_LAT = 43.4623; var PRESET_LON = -3.8099;',
    title: '¿Cuánto es una milla náutica y por qué mide 1.852 metros? | Hectareómetro',
    description: 'Una milla náutica son 1.852 metros exactos (1,852 km, un 15 % más que una milla terrestre). Por qué mide eso, qué es un nudo y tabla de conversión. Míralo dibujado en un mapa.',
    h1: '¿Cuánto es una milla náutica?',
    intro,
    question: '¿Cuánto es una milla náutica?',
    answer: 'Una milla náutica son 1.852 metros exactos, es decir 1,852 kilómetros o unas 1,15 millas terrestres. Equivale aproximadamente a un minuto de arco de meridiano.',
    faqs: [
      { q: '¿Cuántos metros tiene una milla náutica?', a: 'Exactamente 1.852 metros, es decir 1,852 km. Es un valor definido por convenio internacional desde 1929, no una medida aproximada.' },
      { q: '¿Cuántos kilómetros son una milla náutica?', a: '1,852 km. A la inversa, un kilómetro son 0,54 millas náuticas.' },
      { q: '¿Por qué una milla náutica mide 1.852 metros?', a: 'Porque equivale aproximadamente a un minuto de arco de meridiano: 21.600 minutos por vuelta a la Tierra × 1.852 m dan 40.003 km, casi exactamente el meridiano terrestre. Así, en una carta náutica un minuto de latitud es una milla náutica.' },
      { q: '¿Qué diferencia hay entre una milla náutica y una milla terrestre?', a: 'La milla terrestre mide 1.609,344 m y la náutica 1.852 m: la náutica es un 15 % más larga. Una milla náutica equivale a 1,15 millas terrestres.' },
      { q: '¿Cuánto es un nudo en kilómetros por hora?', a: 'Un nudo es una milla náutica por hora, o sea 1,852 km/h. Un barco a 20 nudos navega a unos 37 km/h. No se dice «nudos por hora»: la hora ya está incluida en el nudo.' },
      { q: '¿Cuántas millas náuticas son las aguas territoriales?', a: '12 millas náuticas desde la costa, unos 22,2 km. La zona económica exclusiva llega a 200 millas náuticas, unos 370,4 km.' },
    ],
    linkLabel: '¿Cuánto es una milla náutica?',
  };
  }

  // English mirror (universal topic). Preset centred on the Strait of Dover;
  // leads with metres (the definition) and gives feet and statute miles too.
  const distUrl = '/en/distances/?d=1852&u=m&lat=51.1279&lon=1.3134&z=13';
  const dist = (d, z) => `/en/distances/?d=${d}&u=km&lat=51.1279&lon=1.3134&z=${z}`;
  const intro = `      <p>
        <b>A nautical mile is exactly 1,852 metres</b>: <b><a href="${distUrl}">1.852
        kilometres</a></b>, about <b>1.15 statute miles</b> or <b>6,076 feet</b>. The figure is not
        arbitrary — the nautical mile was born measuring the Earth, and it corresponds to roughly
        <b>one minute of arc of a meridian</b>. The drawing above shows that 1,852 m radius over the
        Strait of Dover; drag the map to your own coast to see it to scale.
      </p>
      <p>
        That makes the nautical mile <b>15 % longer</b> than
        <a href="/en/what-is-a-mile/">the statute mile</a> you use on land (1,609.344 m). So when a ship or an aircraft talks about "miles", they are not the same
        miles as the ones on a road sign.
      </p>

      <h2>Why is it 1,852 metres?</h2>
      <p>
        Because the unit was not built around the metre, but around the planet. A circle has 360
        degrees and each degree is split into 60 minutes of arc: <b>21,600 minutes</b> in all. Give
        each minute of a meridian one nautical mile and a full meridian comes to 21,600 nautical
        miles, that is <b>40,003 kilometres</b> — while the real meridian measures about 40,008 km.
        A remarkably good approximation.
      </p>
      <p>
        That choice has a huge practical advantage at sea: on a nautical chart, <b>one minute of
        latitude is exactly one nautical mile</b>. You pick up the distance with dividers, take it
        to the latitude scale in the margin and read it off directly. And a full degree of latitude
        is 60 nautical miles, or <a href="${dist('111.12', 8)}">111.12 km</a>.
      </p>

      <h2>From the Admiralty mile to 1,852 metres</h2>
      <p>
        Until 1929 there was no single nautical mile: every country used its own. Britain sailed
        with the <b>Admiralty mile</b> of 6,080 feet (<b>1,853.184 m</b>), and the United States
        worked with a slightly different value. The <b>First International Extraordinary
        Hydrographic Conference</b>, held in Monaco in <b>1929</b>, settled it by fixing the
        <b>international nautical mile at exactly 1,852 metres</b>. The United States adopted the
        definition in <b>1954</b> and the United Kingdom in <b>1970</b>, retiring its Admiralty
        mile.
      </p>
      <p>
        Why 1,852 and not the "true" value? Because there is no single true value: the Earth is not
        a perfect sphere but an ellipsoid flattened at the poles, so a minute of latitude runs from
        about <b>1,843 m at the equator</b> to some <b>1,862 m near the poles</b>. The 1,852 metres
        are the round compromise that stuck.
      </p>

      <h2>So what is a knot?</h2>
      <p>
        A <b>knot</b> is simply <b>one nautical mile per hour</b>: 1.852 km/h, about 1.15 mph or
        0.514 metres per second (<a href="${NOAA_URL}" target="_blank" rel="noopener">NOAA</a>).
        Watch out for the classic mistake: there is <b>no such thing as "knots per hour"</b>,
        because the hour is already baked into the knot.
      </p>
      <p>
        The name comes from how speed was measured before electronics: the <b>chip log</b>. A
        wooden board tied to a line was thrown off the stern; the line carried <b>knots every 47
        feet 3 inches</b> (about 14.4 m) and the crew counted how many ran out while a
        <b>28-second sandglass</b> emptied. The knots counted were, directly, the nautical miles
        per hour.
      </p>
      <table class="equiv-table">
        <thead><tr><th>Speed</th><th>Equals</th><th>Typical example</th></tr></thead>
        <tbody>
          <tr><td>1 knot</td><td>1.85 km/h (1.15 mph)</td><td>a very slow stroll</td></tr>
          <tr><td>6 knots</td><td>11.1 km/h (6.9 mph)</td><td>a cruising sailboat</td></tr>
          <tr><td>20 knots</td><td>37 km/h (23 mph)</td><td>a container ship</td></tr>
          <tr><td>30 knots</td><td>55.6 km/h (35 mph)</td><td>a speedboat or a frigate</td></tr>
          <tr><td>480 knots</td><td>889 km/h (552 mph)</td><td>an airliner at cruise</td></tr>
        </tbody>
      </table>

      <h2>Nautical mile, statute mile and kilometre</h2>
      <table class="equiv-table">
        <thead><tr><th>Unit</th><th>In metres</th><th>In nautical miles</th></tr></thead>
        <tbody>
          <tr><td>Kilometre</td><td>1,000 m</td><td>0.54 nmi</td></tr>
          <tr><td>Statute mile</td><td>1,609.344 m</td><td>0.87 nmi</td></tr>
          <tr><td>Nautical mile</td><td>1,852 m</td><td>1 nmi</td></tr>
        </tbody>
      </table>
      <p>
        The other way round: one nautical mile is <b>1.15 statute miles</b> and <b>6,076 feet</b>.
        It is abbreviated <b>M</b> at sea, <b>NM</b> in aviation and <b>nmi</b> elsewhere.
      </p>

      <h2>Nautical mile conversion table</h2>
      <p>Click any distance to see it drawn to scale above:</p>
      <table class="equiv-table">
        <thead><tr><th>Nautical miles</th><th>Distance</th></tr></thead>
        <tbody>
          <tr><td>1 nautical mile</td><td><a href="${distUrl}">1,852 m</a> (1.852 km · 1.15 mi)</td></tr>
          <tr><td>2 nautical miles</td><td><a href="${dist('3.704', 12)}">3.7 km</a> (2.3 mi)</td></tr>
          <tr><td>5 nautical miles</td><td><a href="${dist('9.26', 11)}">9.26 km</a> (5.75 mi)</td></tr>
          <tr><td>10 nautical miles</td><td><a href="${dist('18.52', 10)}">18.52 km</a> (11.5 mi)</td></tr>
          <tr><td>12 nautical miles (territorial waters)</td><td><a href="${dist('22.224', 10)}">22.2 km</a> (13.8 mi)</td></tr>
          <tr><td>100 nautical miles</td><td><a href="${dist('185.2', 7)}">185.2 km</a> (115 mi)</td></tr>
          <tr><td>200 nautical miles (exclusive economic zone)</td><td><a href="${dist('370.4', 6)}">370.4 km</a> (230 mi)</td></tr>
        </tbody>
      </table>

      <h2>Where you will run into nautical miles</h2>
      <p>
        Beyond ships and aircraft, the nautical mile is the unit that draws maritime borders. The
        law of the sea (the United Nations Convention on the Law of the Sea) measures from the coast
        <b>12 nautical miles of territorial waters</b> (about
        <a href="${dist('22.224', 10)}">22.2 km</a>), 24 for the contiguous zone and
        <b>200 nautical miles of exclusive economic zone</b>
        (<a href="${dist('370.4', 6)}">370.4 km</a>) — hence the famous "200-mile limit" of fishing
        grounds. For scale, the Strait of Dover under the map above is about 18 nautical miles
        across at its narrowest, so those 12 miles of territorial waters nearly meet in the middle.
      </p>
      <p>
        If you want to measure an actual passage rather than a radius, trace it point by point with
        the <a href="/en/measure-distance/">measure-a-distance tool</a>: it gives you the length of
        whatever route you draw on the map.
      </p>

      <h2>Frequently asked questions</h2>
      <dl class="faq">
        <dt>How many metres are in a nautical mile?</dt>
        <dd>Exactly <a href="${distUrl}">1,852 metres</a>, that is 1.852 km. It is a value fixed by
          international agreement since 1929, not an approximation.</dd>

        <dt>How long is a nautical mile in miles?</dt>
        <dd>1.15 statute miles (1.852 km, or 6,076 feet). The other way round, a statute mile is
          0.87 nautical miles.</dd>

        <dt>Why is a nautical mile 1,852 metres?</dt>
        <dd>Because it corresponds to roughly one minute of arc of a meridian: 21,600 minutes around
          the Earth × 1,852 m give 40,003 km, almost exactly the Earth's meridian. That is why one
          minute of latitude on a chart is one nautical mile.</dd>

        <dt>What is the difference between a nautical mile and a statute mile?</dt>
        <dd>The statute mile is 1,609.344 m and the nautical mile is 1,852 m: the nautical mile is
          15 % longer, or 1.15 statute miles.</dd>

        <dt>How fast is one knot?</dt>
        <dd>A knot is one nautical mile per hour, so 1.852 km/h or about 1.15 mph. A ship doing 20
          knots is sailing at roughly 37 km/h (23 mph). Never say "knots per hour": the hour is
          already part of the knot.</dd>

        <dt>How many nautical miles are territorial waters?</dt>
        <dd>12 nautical miles from the coast, about 22.2 km. The exclusive economic zone extends to
          200 nautical miles, some 370.4 km.</dd>
      </dl>
      <p>
        Want to keep playing with distances? See <a href="/en/how-far-is-10000-steps/">how far
        10,000 steps is</a> or open the <a href="/en/distances/">distances tool</a> and draw your
        own. And if areas are more your thing, there is the <a href="/en/">Hectareometer</a>.
      </p>`;
  return {
    section: 'distancias', lang: 'en', key: 'milla-nautica', ha: 0,
    family: 'distancias', published: '2026-07-29', modified: '2026-09-04',
    slug: 'how-long-is-a-nautical-mile',
    path: NAUTICAL_ALTERNATES.en, alternates: NAUTICAL_ALTERNATES,
    dist: 1852, distUnit: 'm',
    presetExtra: ' var PRESET_ZOOM = 13; var PRESET_LAT = 51.1279; var PRESET_LON = 1.3134;',
    title: 'How long is a nautical mile, and why 1,852 metres? | Hectareometer',
    description: 'A nautical mile is exactly 1,852 metres (1.852 km, 1.15 statute miles) — 15 % longer than a land mile. Why it measures that, what a knot is and a conversion table, drawn on a map.',
    h1: 'How long is a nautical mile?',
    intro,
    question: 'How long is a nautical mile?',
    answer: 'A nautical mile is exactly 1,852 metres: 1.852 kilometres, about 1.15 statute miles or 6,076 feet. It corresponds to roughly one minute of arc of a meridian.',
    faqs: [
      { q: 'How many metres are in a nautical mile?', a: 'Exactly 1,852 metres, that is 1.852 km. It is a value fixed by international agreement since 1929, not an approximation.' },
      { q: 'How long is a nautical mile in miles?', a: '1.15 statute miles (1.852 km, or 6,076 feet). The other way round, a statute mile is 0.87 nautical miles.' },
      { q: 'Why is a nautical mile 1,852 metres?', a: "Because it corresponds to roughly one minute of arc of a meridian: 21,600 minutes around the Earth × 1,852 m give 40,003 km, almost exactly the Earth's meridian. That is why one minute of latitude on a chart is one nautical mile." },
      { q: 'What is the difference between a nautical mile and a statute mile?', a: 'The statute mile is 1,609.344 m and the nautical mile is 1,852 m: the nautical mile is 15 % longer, or 1.15 statute miles.' },
      { q: 'How fast is one knot?', a: 'A knot is one nautical mile per hour, so 1.852 km/h or about 1.15 mph. A ship doing 20 knots is sailing at roughly 37 km/h (23 mph). Never say "knots per hour": the hour is already part of the knot.' },
      { q: 'How many nautical miles are territorial waters?', a: '12 nautical miles from the coast, about 22.2 km. The exclusive economic zone extends to 200 nautical miles, some 370.4 km.' },
    ],
    linkLabel: 'How long is a nautical mile?',
  };
}

// ¿Cuánto mide un maratón? Bilingual (universal topic). The embedded distances
// tool is preset to a 42.195 km radius circle over Madrid (es) and a 26.2-mile
// one over London (en) — same circle, each language's headline figure.
// Data validated 2026-08-05 (web):
// · The distance is 42.195 km exactly (26 miles 385 yards = 41,842.94 m +
//   352.04 m); half marathon 21.0975 km (13.11 mi).
// · 1896 Athens: ~40 km, Marathon to Athens. Distances varied for two decades:
//   Stockholm 1912 ran 40.2 km, Antwerp 1920 ran 42.75 km.
// · London 1908: the course started on the East Lawn of Windsor Castle (with
//   Edward VII's permission, so the royal children could watch) and finished at
//   White City Stadium, where the lap was cut to 385 yards to end in front of
//   the royal box → "about 26 miles plus 385 yards on the track". The IAAF
//   adopted that distance in 1921; its minutes are silent as to why.
//   (Wikipedia, Athletics at the 1908 Summer Olympics – Men's marathon.)
// · Straight-line distances computed with the haversine formula: Windsor Castle
//   → White City 26.5 km; Madrid → El Escorial 42.2 km; Madrid → Aranjuez
//   43.7 km; central London → Guildford 43.0 km.
// · Average finish times: 4:29:53 overall, 4:21:03 men, 4:48:45 women — the
//   RunRepeat study of 19,614,975 results from 32,335 races (2008-2018).
// · World records: men 1:59:30, Sabastian Sawe (KEN), London, 2026-04-26 (first
//   sub-2-hour marathon in a race); women mixed-sex 2:09:56, Ruth Chepng'etich
//   (KEN), Chicago, 2024-10-13; women-only 2:15:41, Tigst Assefa (ETH), London,
//   2026-04-26.
// Sources: https://en.wikipedia.org/wiki/Athletics_at_the_1908_Summer_Olympics_%E2%80%93_Men%27s_marathon ·
// https://en.wikipedia.org/wiki/Marathon_world_record_progression ·
// https://runrepeat.com/research-marathon-performance-across-nations
const MARATHON_KM = 42.195;
const MARATHON_ALTERNATES = {
  es: '/cuanto-mide-un-maraton/',
  en: '/en/how-long-is-a-marathon/',
};

function marathonArticle(lang) {
  const es = lang === 'es';
  const OLYMPIC_1908_URL = 'https://en.wikipedia.org/wiki/Athletics_at_the_1908_Summer_Olympics_%E2%80%93_Men%27s_marathon';
  const WR_URL = 'https://en.wikipedia.org/wiki/Marathon_world_record_progression';
  const RUNREPEAT_URL = 'https://runrepeat.com/research-marathon-performance-across-nations';

  if (es) {
  const distUrl = '/distancias/?d=42.195&u=km&lat=40.4168&lon=-3.7038&z=9';
  const dist = (d, z) => `/distancias/?d=${d}&u=km&lat=40.4168&lon=-3.7038&z=${z}`;
  const intro = `      <p>
        Un <b>maratón mide 42,195 kilómetros</b>: <b><a href="${distUrl}">42.195 metros</a></b>
        exactos, o 26 millas y 385 yardas, que es de donde sale la cifra. El
        <b>medio maratón</b> son justo la mitad, <b><a href="${dist('21.0975', 10)}">21,0975
        km</a></b>. El dibujo de arriba pone esos 42,195 km como radio con centro en Madrid:
        arrastra el mapa hasta tu ciudad para ver hasta dónde llegarías en línea recta si corrieras
        un maratón sin girar.
      </p>
      <p>
        Desde el centro de Madrid, 42 kilómetros en línea recta te dejan justo en <b>El
        Escorial</b> (42,2 km) o pasado <b>Aranjuez</b> (43,7 km). Es la magnitud que sorprende
        cuando se dibuja: un maratón no es «una carrera larga», es cruzar una provincia entera de
        parte a parte.
      </p>

      <h2>¿Por qué un maratón mide 42,195 km?</h2>
      <p>
        Porque una familia real quiso ver la salida desde su jardín. Suena a chiste, pero es
        básicamente lo que pasó.
      </p>
      <p>
        El primer maratón olímpico, en <b>Atenas 1896</b>, recorrió unos <b>40 kilómetros</b>: los
        que separan la localidad de Maratón de Atenas, en homenaje a la leyenda del soldado que
        llevó corriendo la noticia de la victoria sobre los persas. Durante dos décadas la distancia
        fue orientativa y cambiaba en cada edición: <b>Estocolmo 1912</b> corrió 40,2 km y
        <b>Amberes 1920</b>, 42,75 km.
      </p>
      <p>
        La cifra definitiva nació en <b>Londres 1908</b>. La organización quiso que la carrera
        saliera del <b>castillo de Windsor</b> —concretamente del <i>East Lawn</i>, el jardín junto
        a la terraza privada, con permiso de Eduardo VII, para que los niños de la familia real
        vieran la salida desde allí— y terminara en el <b>estadio de White City</b>, en Londres.
        Para que la meta quedara <b>frente al palco real</b>, la última vuelta a la pista se recortó
        a <b>385 yardas</b> (352 metros). Total: <b>26 millas y 385 yardas</b>, es decir
        <b>42.195 metros</b>
        (<a href="${OLYMPIC_1908_URL}" target="_blank" rel="noopener">actas de la carrera</a>).
      </p>
      <p>
        En <b>1921</b>, la IAAF (hoy World Athletics) decidió unificar la distancia y eligió
        precisamente la de Londres 1908. Las actas de aquella reunión <b>no explican por qué</b>:
        simplemente se adoptó, y de ahí que hoy medio mundo corra una distancia que se fijó para
        cuadrar con un palco.
      </p>
      <table class="equiv-table">
        <thead><tr><th>42,195 km son…</th><th>Equivalen a</th></tr></thead>
        <tbody>
          <tr><td>En metros</td><td>42.195 m</td></tr>
          <tr><td>En millas</td><td>26,22 millas (26 millas y 385 yardas)</td></tr>
          <tr><td>En medios maratones</td><td>2 (de 21,0975 km)</td></tr>
          <tr><td>En pasos</td><td>unos 56.000 (<a href="/cuanto-son-10000-pasos/">a 0,75 m por paso</a>)</td></tr>
          <tr><td>En millas náuticas</td><td>22,8 (<a href="/cuanto-es-una-milla-nautica/">de 1.852 m</a>)</td></tr>
        </tbody>
      </table>

      <h2>Un detalle curioso del recorrido de 1908</h2>
      <p>
        En línea recta, del castillo de Windsor al estadio de White City hay
        <b><a href="${dist('26.5', 10)}">26,5 kilómetros</a></b>. Los corredores hicieron 42,195: el
        recorrido real da vueltas, como cualquier maratón urbano. Es la diferencia entre el radio que
        dibuja esta herramienta y los kilómetros que de verdad se corren, y por eso ningún maratón
        «llega» tan lejos como parece: <a href="/medir-distancias/">dibuja la ruta punto a punto</a>
        si quieres medir un trazado real.
      </p>

      <h2>Ritmos y tiempos: cuánto se tarda en correr un maratón</h2>
      <p>
        La media mundial está en torno a las <b>4 horas y media</b>. El mayor análisis publicado,
        con <b>19,6 millones de resultados</b> de más de 32.000 carreras
        (<a href="${RUNREPEAT_URL}" target="_blank" rel="noopener">RunRepeat</a>), da un tiempo medio
        de <b>4 h 29 min</b>: <b>4 h 21 min</b> los hombres y <b>4 h 49 min</b> las mujeres.
      </p>
      <table class="equiv-table">
        <thead><tr><th>Tiempo final</th><th>Ritmo</th><th>Velocidad</th></tr></thead>
        <tbody>
          <tr><td>3 h 00 min</td><td>4:16 min/km</td><td>14,1 km/h</td></tr>
          <tr><td>3 h 30 min</td><td>4:59 min/km</td><td>12,1 km/h</td></tr>
          <tr><td>4 h 00 min</td><td>5:41 min/km</td><td>10,6 km/h</td></tr>
          <tr><td>4 h 30 min (la media)</td><td>6:24 min/km</td><td>9,4 km/h</td></tr>
          <tr><td>5 h 00 min</td><td>7:07 min/km</td><td>8,4 km/h</td></tr>
          <tr><td>6 h 00 min</td><td>8:32 min/km</td><td>7,0 km/h</td></tr>
        </tbody>
      </table>
      <p>
        En el otro extremo está el <b>récord del mundo masculino</b>: <b>1 h 59 min 30 s</b>, de
        <b>Sabastian Sawe</b> en el maratón de Londres del 26 de abril de 2026, la primera vez que se
        baja de dos horas en competición
        (<a href="${WR_URL}" target="_blank" rel="noopener">World Athletics</a>). Son
        <b>2:50 min/km</b> durante 42 kilómetros seguidos, a <b>21,2 km/h</b>: el ritmo al que la
        mayoría de la gente corre 400 metros. En mujeres, el récord en carrera mixta es de
        <b>2 h 09 min 56 s</b> (Ruth Chepng'etich, Chicago 2024) y el de carrera solo femenina,
        <b>2 h 15 min 41 s</b> (Tigst Assefa, Londres 2026).
      </p>

      <h2>Las distancias de carrera, dibujadas</h2>
      <p>Pincha en cualquiera para verla a escala arriba, con centro en Madrid:</p>
      <table class="equiv-table">
        <thead><tr><th>Carrera</th><th>Distancia</th></tr></thead>
        <tbody>
          <tr><td>5K</td><td><a href="${dist('5', 12)}">5 km</a></td></tr>
          <tr><td>10K</td><td><a href="${dist('10', 11)}">10 km</a></td></tr>
          <tr><td>Media maratón</td><td><a href="${dist('21.0975', 10)}">21,0975 km</a></td></tr>
          <tr><td>Maratón</td><td><a href="${distUrl}">42,195 km</a></td></tr>
          <tr><td>100 km (ultramaratón)</td><td><a href="${dist('100', 8)}">100 km</a></td></tr>
        </tbody>
      </table>
      <p>
        Ojo: son radios en línea recta desde el centro del mapa, no rutas. Sirven para captar la
        magnitud —cuánto abarca un maratón sobre tu ciudad—, no para trazar el recorrido.
      </p>

      <h2>Preguntas frecuentes</h2>
      <dl class="faq">
        <dt>¿Cuántos kilómetros tiene un maratón?</dt>
        <dd>Un maratón mide <a href="${distUrl}">42,195 kilómetros</a>: 42.195 metros, o 26 millas y
          385 yardas.</dd>

        <dt>¿Por qué el maratón mide 42,195 km y no 42 justos?</dt>
        <dd>Por el recorrido de los Juegos Olímpicos de Londres 1908: salía del jardín del castillo
          de Windsor y la última vuelta en el estadio de White City se recortó a 385 yardas para
          acabar frente al palco real, lo que dio 26 millas y 385 yardas. La IAAF adoptó esa
          distancia como oficial en 1921.</dd>

        <dt>¿Cuánto mide un medio maratón?</dt>
        <dd>21,0975 km, exactamente la mitad de un maratón. Suele redondearse a 21 km o 21,1 km.</dd>

        <dt>¿Cuánto se tarda en correr un maratón?</dt>
        <dd>La media mundial ronda las 4 horas y media (4 h 29 min según el análisis de RunRepeat con
          19,6 millones de resultados: 4 h 21 min los hombres y 4 h 49 min las mujeres). Bajar de
          3 horas se considera una marca de corredor avanzado.</dd>

        <dt>¿Cuál es el récord del mundo de maratón?</dt>
        <dd>1 h 59 min 30 s, de Sabastian Sawe en el maratón de Londres del 26 de abril de 2026: la
          primera vez que se bajó de dos horas en competición, a un ritmo de 2:50 min/km. En mujeres,
          2 h 09 min 56 s (Ruth Chepng'etich, Chicago 2024) en carrera mixta.</dd>

        <dt>¿Cuántos pasos son un maratón?</dt>
        <dd>Unos 56.000 pasos, con una zancada de 0,75 m; corriendo, la zancada es más larga
          (1-1,5 m), así que un maratón puede quedarse en 30.000-40.000 zancadas.</dd>
      </dl>
      <p>
        ¿Quieres seguir jugando con distancias? Mira <a href="/cuanto-son-10000-pasos/">cuántos
        kilómetros son 10.000 pasos</a>, <a href="/cuanto-es-una-milla-nautica/">cuánto es una milla
        náutica</a> o abre la <a href="/distancias/">herramienta de distancias</a> y dibuja la tuya.
        Y si lo tuyo son las superficies, tienes el <a href="/">Hectareómetro</a>.
      </p>`;
  return {
    section: 'distancias', lang: 'es', key: 'maraton', ha: 0,
    family: 'distancias', published: '2026-08-04', modified: '2026-08-04',
    slug: 'cuanto-mide-un-maraton',
    path: MARATHON_ALTERNATES.es, alternates: MARATHON_ALTERNATES,
    dist: MARATHON_KM, distUnit: 'km',
    presetExtra: ' var PRESET_ZOOM = 9; var PRESET_LAT = 40.4168; var PRESET_LON = -3.7038;',
    title: '¿Cuántos kilómetros tiene un maratón y por qué 42,195? | Hectareómetro',
    description: 'Un maratón mide 42,195 km (26 millas y 385 yardas) y el medio maratón 21,0975 km. Por qué esa cifra tan rara, ritmos y tiempos, y el maratón dibujado a escala sobre tu ciudad.',
    h1: '¿Cuánto mide un maratón?',
    intro,
    question: '¿Cuánto mide un maratón?',
    answer: 'Un maratón mide 42,195 kilómetros, es decir 42.195 metros o 26 millas y 385 yardas. El medio maratón es exactamente la mitad: 21,0975 km.',
    faqs: [
      { q: '¿Cuántos kilómetros tiene un maratón?', a: 'Un maratón mide 42,195 kilómetros: 42.195 metros, o 26 millas y 385 yardas.' },
      { q: '¿Por qué el maratón mide 42,195 km y no 42 justos?', a: 'Por el recorrido de los Juegos Olímpicos de Londres 1908: salía del jardín del castillo de Windsor y la última vuelta en el estadio de White City se recortó a 385 yardas para acabar frente al palco real, lo que dio 26 millas y 385 yardas. La IAAF adoptó esa distancia como oficial en 1921.' },
      { q: '¿Cuánto mide un medio maratón?', a: '21,0975 km, exactamente la mitad de un maratón. Suele redondearse a 21 km o 21,1 km.' },
      { q: '¿Cuánto se tarda en correr un maratón?', a: 'La media mundial ronda las 4 horas y media (4 h 29 min según el análisis de RunRepeat con 19,6 millones de resultados: 4 h 21 min los hombres y 4 h 49 min las mujeres). Bajar de 3 horas se considera una marca de corredor avanzado.' },
      { q: '¿Cuál es el récord del mundo de maratón?', a: '1 h 59 min 30 s, de Sabastian Sawe en el maratón de Londres del 26 de abril de 2026: la primera vez que se bajó de dos horas en competición, a un ritmo de 2:50 min/km. En mujeres, 2 h 09 min 56 s (Ruth Chepng\'etich, Chicago 2024) en carrera mixta.' },
      { q: '¿Cuántos pasos son un maratón?', a: 'Unos 56.000 pasos, con una zancada de 0,75 m; corriendo, la zancada es más larga (1-1,5 m), así que un maratón puede quedarse en 30.000-40.000 zancadas.' },
    ],
    linkLabel: '¿Cuánto mide un maratón?',
  };
  }

  // English mirror (universal topic). Preset centred on London and expressed in
  // miles (26.2 mi is the iconic figure in English; the circle is the same
  // 42.195 km radius), which is also the en tool's default unit.
  const distUrl = '/en/distances/?d=26.2&u=mi&lat=51.5074&lon=-0.1278&z=9';
  const dist = (d, z) => `/en/distances/?d=${d}&u=mi&lat=51.5074&lon=-0.1278&z=${z}`;
  const intro = `      <p>
        A <b>marathon is 26.2 miles</b> — <b><a href="${distUrl}">26 miles and 385 yards</a></b>, to
        be exact, or <b>42.195 kilometres</b>. A <b>half marathon</b> is precisely half of that:
        <b><a href="${dist('13.11', 10)}">13.11 miles</a></b> (21.0975 km). The drawing above uses
        those 26.2 miles as a radius centred on London: drag the map to your own city to see how far
        you would get if you ran a marathon in a straight line.
      </p>
      <p>
        From central London, 26.2 miles as the crow flies lands you in <b>Guildford</b> (26.7 mi /
        43.0 km). That is the thing the drawing makes obvious: a marathon is not "a long race", it
        is crossing a whole county.
      </p>

      <h2>Why is a marathon 26.2 miles?</h2>
      <p>
        Because a royal family wanted to watch the start from its garden. It sounds like a joke, but
        that is essentially what happened.
      </p>
      <p>
        The first Olympic marathon, in <b>Athens 1896</b>, covered about <b>40 km</b> (25 miles) —
        the road from the town of Marathon to Athens, honouring the legend of the soldier who ran to
        announce the victory over the Persians. For two decades the distance was approximate and
        changed every Games: <b>Stockholm 1912</b> ran 40.2 km and <b>Antwerp 1920</b> ran 42.75 km.
      </p>
      <p>
        The figure we use today was born at <b>London 1908</b>. The organisers wanted the race to
        start at <b>Windsor Castle</b> — on the <i>East Lawn</i>, beside the private terrace, with
        Edward VII's permission, so the royal children could watch the start — and to finish inside
        <b>White City Stadium</b>. To bring the finish line <b>in front of the royal box</b>, the
        final lap of the track was cut to <b>385 yards</b> (352 m). The total: <b>26 miles and 385
        yards</b>, i.e. <b>42,195 metres</b>
        (<a href="${OLYMPIC_1908_URL}" target="_blank" rel="noopener">race records</a>).
      </p>
      <p>
        In <b>1921</b> the IAAF (now World Athletics) standardised the marathon and picked exactly
        the London 1908 distance. The minutes of that meeting <b>give no reason why</b>: it was
        simply adopted — which is how half the world came to run a distance set to line up with a
        grandstand.
      </p>
      <table class="equiv-table">
        <thead><tr><th>26.2 miles is…</th><th>Equal to</th></tr></thead>
        <tbody>
          <tr><td>In kilometres</td><td>42.195 km (42,195 m)</td></tr>
          <tr><td>In miles and yards</td><td>26 miles 385 yards</td></tr>
          <tr><td>In half marathons</td><td>2 (of 13.11 mi / 21.0975 km)</td></tr>
          <tr><td>In steps</td><td>about 56,000 (<a href="/en/how-far-is-10000-steps/">at a 0.75 m stride</a>)</td></tr>
          <tr><td>In nautical miles</td><td>22.8 (<a href="/en/how-long-is-a-nautical-mile/">of 1,852 m</a>)</td></tr>
        </tbody>
      </table>

      <h2>A curious detail about the 1908 course</h2>
      <p>
        In a straight line, Windsor Castle to White City Stadium is
        <b><a href="${dist('16.5', 10)}">16.5 miles</a></b> (26.5 km). The runners covered 26.2
        miles: the real course winds, as every city marathon does. That is the difference between the
        radius this tool draws and the miles actually run — and why no marathon reaches as far as it
        sounds. <a href="/en/measure-distance/">Trace a route point by point</a> if you want to
        measure an actual course.
      </p>

      <h2>Pace and finishing times</h2>
      <p>
        The worldwide average is around <b>4 hours 30 minutes</b>. The largest published analysis,
        covering <b>19.6 million results</b> from more than 32,000 races
        (<a href="${RUNREPEAT_URL}" target="_blank" rel="noopener">RunRepeat</a>), puts the average
        finish at <b>4:29:53</b> — <b>4:21:03</b> for men and <b>4:48:45</b> for women.
      </p>
      <table class="equiv-table">
        <thead><tr><th>Finish time</th><th>Pace</th><th>Speed</th></tr></thead>
        <tbody>
          <tr><td>3:00</td><td>6:52 min/mi (4:16 min/km)</td><td>8.7 mph</td></tr>
          <tr><td>3:30</td><td>8:01 min/mi (4:59 min/km)</td><td>7.5 mph</td></tr>
          <tr><td>4:00</td><td>9:09 min/mi (5:41 min/km)</td><td>6.6 mph</td></tr>
          <tr><td>4:30 (the average)</td><td>10:18 min/mi (6:24 min/km)</td><td>5.8 mph</td></tr>
          <tr><td>5:00</td><td>11:27 min/mi (7:07 min/km)</td><td>5.2 mph</td></tr>
          <tr><td>6:00</td><td>13:44 min/mi (8:32 min/km)</td><td>4.4 mph</td></tr>
        </tbody>
      </table>
      <p>
        At the other end sits the <b>men's world record</b>: <b>1:59:30</b>, set by <b>Sabastian
        Sawe</b> at the London Marathon on 26 April 2026 — the first sub-two-hour marathon in a race
        (<a href="${WR_URL}" target="_blank" rel="noopener">World Athletics</a>). That is
        <b>4:34 min/mi</b> (2:50 min/km) held for 26.2 miles, at <b>13.2 mph</b>: roughly the pace
        most people can hold for 400 metres. For women, the mixed-race record is <b>2:09:56</b>
        (Ruth Chepng'etich, Chicago 2024) and the women-only record <b>2:15:41</b> (Tigst Assefa,
        London 2026).
      </p>

      <h2>Race distances, drawn to scale</h2>
      <p>Click any of them to see it above, centred on London:</p>
      <table class="equiv-table">
        <thead><tr><th>Race</th><th>Distance</th></tr></thead>
        <tbody>
          <tr><td>5K</td><td><a href="${dist('3.11', 12)}">3.11 mi</a> (5 km)</td></tr>
          <tr><td>10K</td><td><a href="${dist('6.21', 11)}">6.21 mi</a> (10 km)</td></tr>
          <tr><td>Half marathon</td><td><a href="${dist('13.11', 10)}">13.11 mi</a> (21.0975 km)</td></tr>
          <tr><td>Marathon</td><td><a href="${distUrl}">26.2 mi</a> (42.195 km)</td></tr>
          <tr><td>100 km (ultramarathon)</td><td><a href="${dist('62.14', 8)}">62.14 mi</a> (100 km)</td></tr>
        </tbody>
      </table>
      <p>
        Bear in mind these are straight-line radii from the centre of the map, not routes. They are
        for grasping the scale — how much of your city a marathon spans — not for plotting a course.
      </p>

      <h2>Frequently asked questions</h2>
      <dl class="faq">
        <dt>How long is a marathon?</dt>
        <dd>A marathon is <a href="${distUrl}">26.2 miles</a>: 26 miles and 385 yards, or
          42.195 kilometres (42,195 m).</dd>

        <dt>Why is a marathon 26 miles and 385 yards?</dt>
        <dd>Because of the 1908 London Olympic course: it started on the lawn of Windsor Castle and
          the final lap inside White City Stadium was cut to 385 yards so the finish line sat in
          front of the royal box, giving 26 miles 385 yards. The IAAF made that distance official in
          1921.</dd>

        <dt>How long is a half marathon?</dt>
        <dd>13.11 miles (21.0975 km), exactly half a marathon. It is usually rounded to 13.1 miles or
          21 km.</dd>

        <dt>How long does it take to run a marathon?</dt>
        <dd>The worldwide average is about 4 hours 30 minutes (4:29:53 in RunRepeat's analysis of
          19.6 million results: 4:21:03 for men and 4:48:45 for women). Breaking 3 hours is
          considered an advanced-runner mark.</dd>

        <dt>What is the marathon world record?</dt>
        <dd>1:59:30, set by Sabastian Sawe at the London Marathon on 26 April 2026 — the first
          sub-two-hour marathon in a race, at 2:50 min/km (4:34 min/mi). For women, 2:09:56 (Ruth
          Chepng'etich, Chicago 2024) in a mixed race.</dd>

        <dt>How many steps are in a marathon?</dt>
        <dd>About 56,000 walking steps at a 0.75 m stride. Running strides are longer (1–1.5 m), so
          running a marathon can take 30,000–40,000 strides.</dd>
      </dl>
      <p>
        Want to keep playing with distances? See <a href="/en/how-far-is-10000-steps/">how far
        10,000 steps is</a>, <a href="/en/how-long-is-a-nautical-mile/">how long a nautical mile
        is</a>, or open the <a href="/en/distances/">distances tool</a> and draw your own. And if
        areas are more your thing, there is the <a href="/en/">Hectareometer</a>.
      </p>`;
  return {
    section: 'distancias', lang: 'en', key: 'maraton', ha: 0,
    family: 'distancias', published: '2026-08-04', modified: '2026-08-04',
    slug: 'how-long-is-a-marathon',
    path: MARATHON_ALTERNATES.en, alternates: MARATHON_ALTERNATES,
    dist: 26.2, distUnit: 'mi',
    presetExtra: ' var PRESET_ZOOM = 9; var PRESET_LAT = 51.5074; var PRESET_LON = -0.1278;',
    title: 'How long is a marathon, and why 26.2 miles? | Hectareometer',
    description: 'A marathon is 26.2 miles — 26 miles 385 yards, or 42.195 km — and a half marathon 13.11 miles. Why that odd figure, pace and finishing times, drawn to scale on a map.',
    h1: 'How long is a marathon?',
    intro,
    question: 'How long is a marathon?',
    answer: 'A marathon is 26.2 miles: 26 miles and 385 yards, or 42.195 kilometres. A half marathon is exactly half of that, 13.11 miles (21.0975 km).',
    faqs: [
      { q: 'How long is a marathon?', a: 'A marathon is 26.2 miles: 26 miles and 385 yards, or 42.195 kilometres (42,195 m).' },
      { q: 'Why is a marathon 26 miles and 385 yards?', a: 'Because of the 1908 London Olympic course: it started on the lawn of Windsor Castle and the final lap inside White City Stadium was cut to 385 yards so the finish line sat in front of the royal box, giving 26 miles 385 yards. The IAAF made that distance official in 1921.' },
      { q: 'How long is a half marathon?', a: '13.11 miles (21.0975 km), exactly half a marathon. It is usually rounded to 13.1 miles or 21 km.' },
      { q: 'How long does it take to run a marathon?', a: "The worldwide average is about 4 hours 30 minutes (4:29:53 in RunRepeat's analysis of 19.6 million results: 4:21:03 for men and 4:48:45 for women). Breaking 3 hours is considered an advanced-runner mark." },
      { q: 'What is the marathon world record?', a: "1:59:30, set by Sabastian Sawe at the London Marathon on 26 April 2026 — the first sub-two-hour marathon in a race, at 2:50 min/km (4:34 min/mi). For women, 2:09:56 (Ruth Chepng'etich, Chicago 2024) in a mixed race." },
      { q: 'How many steps are in a marathon?', a: 'About 56,000 walking steps at a 0.75 m stride. Running strides are longer (1–1.5 m), so running a marathon can take 30,000–40,000 strides.' },
    ],
    linkLabel: 'How long is a marathon?',
  };
}

// ¿A qué distancia está el horizonte? Bilingual (universal topic).
// Data validated 2026-08-11 (web + computed here):
// · Geometric horizon: d = sqrt(2Rh) → with R = 6,371 km, d(km) = 3.57 × sqrt(h in m).
// · With standard atmospheric refraction the ray curves down, equivalent to an
//   Earth of radius 7R/6 → d(km) = 3.86 × sqrt(h in m), i.e. ~8 % farther.
//   Both are rough: good to a few per cent, more with thermal inversions.
//   Source: Andrew T. Young (SDSU), https://aty.sdsu.edu/explain/atmos_refr/horizon.html
// · Imperial form of the same rules: d(mi) = 1.22 × sqrt(h in ft) geometric,
//   1.32 × sqrt(h in ft) with refraction (= sqrt(7h/4), the classic sailor rule).
// · Curvature drop below the tangent line: 0.0785 m × d(km)² ≈ 8 cm at 1 km,
//   which in imperial is ~8 inches at 1 mile (0.67 ft × d(mi)²).
// · Longest photographed line of sight on Earth: Pic de Finestrelles (2,826 m,
//   Pyrenees) → Pic Gaspard (3,883 m, Écrins, Alps), 443 km, by Marc Bret at
//   dawn on 2016-07-16; recognised by Guinness World Records. Checked here with
//   haversine: 442.5 km. Pure geometry caps that pair at 3.57×(√2826+√3883) =
//   412 km, refraction raises the ceiling to 446 km — the shot only exists
//   because the air bends light.
//   Sources: https://en.wikipedia.org/wiki/Pic_de_Finestrelles ·
//   https://en.wikipedia.org/wiki/Pic_Gaspard ·
//   https://beyondhorizons.eu/2016/08/03/pic-de-finestrelles-pic-gaspard-ecrins-443-km/
// · Teide (3,715 m) to the west coast of Gran Canaria (Punta de Sardina):
//   93.5 km by haversine, well inside the 235 km + 5 km two-height limit.
const HORIZON_ALTERNATES = {
  es: '/a-que-distancia-esta-el-horizonte/',
  en: '/en/how-far-away-is-the-horizon/',
};

function horizonArticle(lang) {
  const es = lang === 'es';
  const YOUNG_URL = 'https://aty.sdsu.edu/explain/atmos_refr/horizon.html';
  const RECORD_URL = 'https://beyondhorizons.eu/2016/08/03/pic-de-finestrelles-pic-gaspard-ecrins-443-km/';

  if (es) {
  const distUrl = '/distancias/?d=4.7&u=km&lat=43.3183&lon=-1.9812&z=12';
  const dist = (d, z) => `/distancias/?d=${d}&u=km&lat=43.3183&lon=-1.9812&z=${z}`;
  const intro = `      <p>
        <b>El horizonte está a unos 4,7 kilómetros</b> cuando miras el mar de pie en la playa, con
        los ojos a 1,70 m sobre la arena. Contando la refracción del aire —que curva la luz y deja
        ver un poco más lejos— son unos <b><a href="${distUrl}">5 kilómetros</a></b>. Es un paseo de
        una hora: el borde del mundo visible está mucho más cerca de lo que parece.
      </p>
      <p>
        El círculo de arriba dibuja esos 4,7 km desde la playa de La Concha, en Donostia. Arrastra el
        mapa hasta tu playa, tu ventana o tu montaña para ver hasta dónde llega tu horizonte.
      </p>

      <h2>La fórmula de la distancia al horizonte</h2>
      <p>
        Solo depende de una cosa: <b>lo alto que tengas los ojos</b>. Con la altura <i>h</i> en
        metros, la distancia al horizonte en kilómetros es:
      </p>
      <table class="equiv-table">
        <thead><tr><th>Fórmula</th><th>Qué calcula</th><th>Ojos a 1,70 m</th></tr></thead>
        <tbody>
          <tr><td><b>d ≈ 3,57 × √h</b></td><td>Horizonte geométrico (Tierra pelada, sin aire)</td><td>4,7 km</td></tr>
          <tr><td><b>d ≈ 3,86 × √h</b></td><td>Horizonte real, con la refracción atmosférica normal</td><td>5,0 km</td></tr>
        </tbody>
      </table>
      <p>
        La primera sale de Pitágoras: la línea que va de tus ojos al punto donde la vista roza la
        Tierra es tangente a la esfera, así que mide √(2·R·h), con <b>R = 6.371 km</b> de radio
        terrestre. Haciendo la cuenta, √(2 × 6.371.000) = 3.569, de ahí el <b>3,57</b>.
      </p>
      <p>
        La segunda añade el aire. La atmósfera es más densa abajo que arriba, así que los rayos de
        luz se curvan ligeramente <b>hacia el suelo</b> y siguen un poco la curvatura del planeta:
        ves algo más lejos de lo que la geometría permitiría. En condiciones normales equivale a una
        Tierra con un radio 7/6 del real, un <b>8 % más de alcance</b>
        (<a href="${YOUNG_URL}" target="_blank" rel="noopener">Andrew T. Young, SDSU</a>). Con
        inversiones térmicas sobre el mar el efecto se dispara, y por eso a veces aparecen espejismos
        de costas o barcos que «deberían» estar ocultos.
      </p>

      <h2>Tabla: a qué distancia está el horizonte según la altura</h2>
      <table class="equiv-table">
        <thead><tr><th>Desde dónde miras</th><th>Altura de los ojos</th><th>Horizonte (geométrico)</th><th>Con refracción</th></tr></thead>
        <tbody>
          <tr><td>Tumbado en la toalla</td><td>0,2 m</td><td>1,6 km</td><td>1,7 km</td></tr>
          <tr><td>De pie en la playa</td><td>1,70 m</td><td><a href="${distUrl}">4,7 km</a></td><td>5,0 km</td></tr>
          <tr><td>En el paseo marítimo o una duna</td><td>5 m</td><td>8,0 km</td><td>8,6 km</td></tr>
          <tr><td>Torre de vigilancia</td><td>10 m</td><td>11,3 km</td><td>12,2 km</td></tr>
          <tr><td>Un décimo piso</td><td>30 m</td><td>19,6 km</td><td><a href="${dist('21.1', 10)}">21,1 km</a></td></tr>
          <tr><td>Un faro</td><td>50 m</td><td>25,2 km</td><td>27,3 km</td></tr>
          <tr><td>Un acantilado</td><td>100 m</td><td>35,7 km</td><td><a href="${dist('38.6', 9)}">38,6 km</a></td></tr>
          <tr><td>Un rascacielos</td><td>250 m</td><td>56,4 km</td><td>61,0 km</td></tr>
          <tr><td>Un monte costero</td><td>500 m</td><td>79,8 km</td><td>86,3 km</td></tr>
          <tr><td>La cima del Teide</td><td>3.715 m</td><td>217,6 km</td><td><a href="${dist('235', 7)}">235,3 km</a></td></tr>
          <tr><td>Un avión de línea</td><td>10.000 m</td><td>357 km</td><td><a href="${dist('386', 6)}">386 km</a></td></tr>
        </tbody>
      </table>
      <p>
        Desde la Estación Espacial Internacional, a 400 km, el horizonte se va a unos
        <b>2.300 km</b>: la mitad de Europa de un vistazo. A esas alturas la fórmula corta ya no
        vale y hay que usar la completa, √(h² + 2·R·h).
      </p>

      <h2>Para ver el doble de lejos hay que subir cuatro veces más</h2>
      <p>
        La raíz cuadrada de la fórmula es la clave y explica lo que todo el mundo nota en la playa:
        <b>ponerse de puntillas no sirve de nada</b>. Como la distancia crece con la raíz de la
        altura, para duplicar tu horizonte necesitas <b>cuadruplicar</b> tu altura sobre el suelo.
      </p>
      <p>
        De los 1,70 m de tus ojos a los 6,80 m de un segundo piso, el horizonte pasa de 5,0 a
        10,1 km. Para verlo al doble otra vez habría que subir a 27 m, y otra vez, a 109 m. Por eso
        los faros se construyen altos y en promontorios, y por eso hace falta un avión para que el
        horizonte se vaya a cientos de kilómetros.
      </p>

      <h2>Por qué se ven montañas a 100 km pero no la costa</h2>
      <p>
        Porque el horizonte no es una pared: es el punto donde tu línea de visión roza el suelo. Todo
        lo que esté <b>más alto</b> que ese punto de roce vuelve a asomar por detrás. Para saber si
        dos cosas se ven entre sí se suman los dos horizontes:
      </p>
      <p>
        <b>d ≈ 3,86 × (√h₁ + √h₂)</b>, con las dos alturas en metros y el resultado en kilómetros.
      </p>
      <p>
        De pie en la playa (5,0 km) puedes ver la cumbre de un monte de 500 m (86,3 km) que esté
        hasta a <b>91 km</b>, aunque su pueblo, al nivel del mar, lleve ochenta kilómetros oculto.
        Es exactamente lo que pasa en Canarias: el <b>Teide</b> (3.715 m) se ve desde la costa oeste
        de Gran Canaria, a <b>93 km</b>, mientras que la playa de enfrente es invisible.
      </p>
      <p>
        El caso extremo es el <b>récord mundial de línea de visión fotografiada</b>: 443 kilómetros
        entre el <b>Pic de Finestrelles</b> (2.826 m, Pirineos) y el <b>Pic Gaspard</b> (3.883 m, en
        los Écrins alpinos), que Marc Bret fotografió al amanecer del 16 de julio de 2016
        (<a href="${RECORD_URL}" target="_blank" rel="noopener">Beyond Horizons</a>). Y aquí está lo
        bonito: la geometría pura da para esa pareja de montañas un máximo de <b>412 km</b>. La foto
        no debería existir. Con la refracción, el techo sube a <b>446 km</b>. Esos 443 km solo son
        posibles porque el aire curva la luz.
      </p>

      <h2>Cuánto se hunde lo que está más allá del horizonte</h2>
      <p>
        Otra forma de mirarlo: cuánto «cae» la superficie de la Tierra respecto a tu línea de visión.
        La caída en metros es <b>0,0785 × d²</b>, con la distancia en kilómetros:
      </p>
      <table class="equiv-table">
        <thead><tr><th>A esta distancia…</th><th>La Tierra se hunde</th></tr></thead>
        <tbody>
          <tr><td>1 km</td><td>8 cm</td></tr>
          <tr><td>5 km</td><td>2,0 m</td></tr>
          <tr><td>10 km</td><td>7,8 m</td></tr>
          <tr><td>20 km</td><td>31 m</td></tr>
          <tr><td>50 km</td><td>196 m</td></tr>
        </tbody>
      </table>
      <p>
        De ahí el clásico del barco que se aleja y <b>desaparece por abajo</b>, casco primero y
        mástil al final. Para alguien de pie en la playa, un velero con el mástil a 10 m sigue siendo
        visible —solo el mástil— hasta unos <b>17 km</b>, más del triple de lo que llega tu
        horizonte. En millas la regla es igual de redonda: la caída son <b>8 pulgadas por milla al
        cuadrado</b>.
      </p>

      <h2>Dibuja tu horizonte</h2>
      <p>Pincha en cualquiera para verlo a escala arriba, con centro en La Concha:</p>
      <table class="equiv-table">
        <thead><tr><th>Mirando desde</th><th>Horizonte</th></tr></thead>
        <tbody>
          <tr><td>La playa (1,70 m)</td><td><a href="${distUrl}">4,7 km</a></td></tr>
          <tr><td>Un décimo piso (30 m)</td><td><a href="${dist('21.1', 10)}">21,1 km</a></td></tr>
          <tr><td>Un acantilado (100 m)</td><td><a href="${dist('38.6', 9)}">38,6 km</a></td></tr>
          <tr><td>El Teide (3.715 m)</td><td><a href="${dist('235', 7)}">235 km</a></td></tr>
          <tr><td>Un avión (10.000 m)</td><td><a href="${dist('386', 6)}">386 km</a></td></tr>
        </tbody>
      </table>
      <p>
        El círculo es el radio en línea recta desde el centro del mapa, así que dibuja justo tu
        horizonte: todo lo que queda dentro está, en teoría, a la vista. Si lo que quieres es medir
        la distancia entre dos puntos concretos —tu ventana y esa montaña—, usa la herramienta de
        <a href="/medir-distancias/">medir distancias</a>.
      </p>

      <h2>Preguntas frecuentes</h2>
      <dl class="faq">
        <dt>¿A qué distancia está el horizonte?</dt>
        <dd>Para una persona de pie en la playa, con los ojos a 1,70 m del suelo, el horizonte está a
          <a href="${distUrl}">4,7 km</a> por geometría pura y a unos 5 km contando la refracción del
          aire. Cuanto más alto mires, más lejos: 21 km desde un décimo piso, 386 km desde un avión.</dd>

        <dt>¿Cuál es la fórmula para calcular la distancia al horizonte?</dt>
        <dd>d ≈ 3,57 × √h, con la altura de los ojos h en metros y la distancia d en kilómetros. Sale
          de la tangente a una esfera de 6.371 km de radio. Si se cuenta la refracción atmosférica
          normal, la constante sube a 3,86 (un 8 % más lejos).</dd>

        <dt>¿Por qué se ve más lejos desde un sitio alto?</dt>
        <dd>Porque el horizonte es el punto donde tu línea de visión roza la superficie curva de la
          Tierra, y cuanto más alto estés, más tarda en rozarla. Ojo: crece con la raíz cuadrada de
          la altura, así que para ver el doble de lejos hay que subir cuatro veces más alto.</dd>

        <dt>¿Hasta dónde se ve desde un avión?</dt>
        <dd>A la altitud de crucero de un avión de línea, unos 10.000 metros, el horizonte está a
          unos 386 km (357 km sin contar la refracción). Desde la Estación Espacial Internacional, a
          400 km de altura, se va hasta unos 2.300 km.</dd>

        <dt>¿Por qué se ven montañas mucho más lejos que el horizonte?</dt>
        <dd>Porque lo que sobresale por encima del punto de roce vuelve a asomar. Sumando los dos
          horizontes, d ≈ 3,86 × (√h₁ + √h₂), un monte de 500 m se ve desde la playa a 91 km, y el
          Teide (3.715 m) se ve desde Gran Canaria, a 93 km, aunque la costa de enfrente esté oculta.
          El récord fotografiado son 443 km, del Pic de Finestrelles al Pic Gaspard.</dd>

        <dt>¿Por qué los barcos desaparecen por abajo?</dt>
        <dd>Porque la superficie del mar se hunde respecto a tu línea de visión: unos 0,0785 × d²
          metros, con d en kilómetros. Primero se pierde el casco y al final el mástil; un velero con
          el mástil a 10 m sigue asomando hasta unos 17 km, aunque tu horizonte esté a 5.</dd>
      </dl>
      <p>
        ¿Quieres seguir jugando con distancias? Mira <a href="/cuanto-es-una-milla-nautica/">cuánto es
        una milla náutica</a>, <a href="/cuanto-mide-un-maraton/">cuánto mide un maratón</a> o abre la
        <a href="/distancias/">herramienta de distancias</a> y dibuja la tuya. Y si lo tuyo son las
        superficies, tienes el <a href="/">Hectareómetro</a>.
      </p>`;
  return {
    section: 'distancias', lang: 'es', key: 'horizonte', ha: 0,
    family: 'distancias', published: '2026-08-11', modified: '2026-10-14',
    slug: 'a-que-distancia-esta-el-horizonte',
    path: HORIZON_ALTERNATES.es, alternates: HORIZON_ALTERNATES,
    dist: 4.7, distUnit: 'km',
    presetExtra: ' var PRESET_ZOOM = 12; var PRESET_LAT = 43.3183; var PRESET_LON = -1.9812;',
    title: '¿A qué distancia está el horizonte? La fórmula y un mapa | Hectareómetro',
    description: 'Desde la playa el horizonte está a solo 4,7 km. La fórmula (3,57 × raíz de la altura), la tabla por alturas, por qué se ven montañas a 100 km y tu horizonte dibujado a escala en un mapa.',
    h1: '¿A qué distancia está el horizonte?',
    intro,
    question: '¿A qué distancia está el horizonte?',
    answer: 'Para una persona de pie en la playa, con los ojos a 1,70 m del suelo, el horizonte está a 4,7 km por geometría pura y a unos 5 km contando la refracción del aire. La fórmula es d ≈ 3,57 × √h, con la altura de los ojos en metros.',
    faqs: [
      { q: '¿A qué distancia está el horizonte?', a: 'Para una persona de pie en la playa, con los ojos a 1,70 m del suelo, el horizonte está a 4,7 km por geometría pura y a unos 5 km contando la refracción del aire. Cuanto más alto mires, más lejos: 21 km desde un décimo piso, 386 km desde un avión.' },
      { q: '¿Cuál es la fórmula para calcular la distancia al horizonte?', a: 'd ≈ 3,57 × √h, con la altura de los ojos h en metros y la distancia d en kilómetros. Sale de la tangente a una esfera de 6.371 km de radio. Si se cuenta la refracción atmosférica normal, la constante sube a 3,86 (un 8 % más lejos).' },
      { q: '¿Por qué se ve más lejos desde un sitio alto?', a: 'Porque el horizonte es el punto donde tu línea de visión roza la superficie curva de la Tierra, y cuanto más alto estés, más tarda en rozarla. Ojo: crece con la raíz cuadrada de la altura, así que para ver el doble de lejos hay que subir cuatro veces más alto.' },
      { q: '¿Hasta dónde se ve desde un avión?', a: 'A la altitud de crucero de un avión de línea, unos 10.000 metros, el horizonte está a unos 386 km (357 km sin contar la refracción). Desde la Estación Espacial Internacional, a 400 km de altura, se va hasta unos 2.300 km.' },
      { q: '¿Por qué se ven montañas mucho más lejos que el horizonte?', a: 'Porque lo que sobresale por encima del punto de roce vuelve a asomar. Sumando los dos horizontes, d ≈ 3,86 × (√h₁ + √h₂), un monte de 500 m se ve desde la playa a 91 km, y el Teide (3.715 m) se ve desde Gran Canaria, a 93 km, aunque la costa de enfrente esté oculta. El récord fotografiado son 443 km, del Pic de Finestrelles al Pic Gaspard.' },
      { q: '¿Por qué los barcos desaparecen por abajo?', a: 'Porque la superficie del mar se hunde respecto a tu línea de visión: unos 0,0785 × d² metros, con d en kilómetros. Primero se pierde el casco y al final el mástil; un velero con el mástil a 10 m sigue asomando hasta unos 17 km, aunque tu horizonte esté a 5.' },
    ],
    linkLabel: '¿A qué distancia está el horizonte?',
  };
  }

  // English mirror (universal topic). Preset centred on Brighton beach and
  // expressed in miles, the en tool's default unit: 2.9 mi is the same 4.7 km.
  const distUrl = '/en/distances/?d=2.9&u=mi&lat=50.8198&lon=-0.1372&z=12';
  const dist = (d, z) => `/en/distances/?d=${d}&u=mi&lat=50.8198&lon=-0.1372&z=${z}`;
  const intro = `      <p>
        <b>The horizon is about 3 miles away</b> — <b><a href="${distUrl}">2.9 miles</a></b>, or
        4.7 km — when you stand on a beach with your eyes 5 ft 7 in (1.70 m) above the sand. Counting
        the refraction of the air, which bends light and lets you see slightly farther, it is closer
        to 3.1 miles (5 km). That is an hour's walk: the edge of the visible world is far nearer than
        it looks.
      </p>
      <p>
        The circle above draws those 2.9 miles from Brighton beach. Drag the map to your own beach,
        window or hilltop to see how far your horizon reaches.
      </p>

      <h2>The horizon distance formula</h2>
      <p>
        It depends on one thing only: <b>how high your eyes are</b>. With the height <i>h</i>, the
        distance to the horizon is:
      </p>
      <table class="equiv-table">
        <thead><tr><th>Formula</th><th>What it gives</th><th>Eyes at 5 ft 7 in</th></tr></thead>
        <tbody>
          <tr><td><b>d ≈ 1.22 × √h</b> (miles, h in feet)<br><b>d ≈ 3.57 × √h</b> (km, h in metres)</td><td>Geometric horizon (bare Earth, no air)</td><td>2.9 mi / 4.7 km</td></tr>
          <tr><td><b>d ≈ 1.32 × √h</b> (miles, h in feet)<br><b>d ≈ 3.86 × √h</b> (km, h in metres)</td><td>Real horizon, with normal atmospheric refraction</td><td>3.1 mi / 5.0 km</td></tr>
        </tbody>
      </table>
      <p>
        The first comes straight from Pythagoras: the line from your eyes to the point where your
        sight grazes the ground is tangent to the sphere, so it measures √(2·R·h) with
        <b>R = 6,371 km</b>, the Earth's radius. Run the numbers and √(2 × 6,371,000) = 3,569 —
        hence the <b>3.57</b>. Sailors know the imperial version as √(7h/4).
      </p>
      <p>
        The second adds the air. The atmosphere is denser at the bottom than at the top, so light
        rays bend slightly <b>downwards</b> and follow the curve of the planet a little: you see
        farther than geometry allows. Under normal conditions it works out as an Earth with 7/6 of
        the real radius, <b>about 8 % more reach</b>
        (<a href="${YOUNG_URL}" target="_blank" rel="noopener">Andrew T. Young, SDSU</a>). Over the
        sea, temperature inversions can push it much further — which is why coastlines and ships that
        "should" be hidden sometimes appear as mirages.
      </p>

      <h2>How far is the horizon, by height</h2>
      <table class="equiv-table">
        <thead><tr><th>Where you are looking from</th><th>Eye height</th><th>Horizon (geometric)</th><th>With refraction</th></tr></thead>
        <tbody>
          <tr><td>Lying on your towel</td><td>8 in (0.2 m)</td><td>1.0 mi (1.6 km)</td><td>1.1 mi (1.7 km)</td></tr>
          <tr><td>Standing on the beach</td><td>5 ft 7 in (1.70 m)</td><td><a href="${distUrl}">2.9 mi</a> (4.7 km)</td><td>3.1 mi (5.0 km)</td></tr>
          <tr><td>Seafront promenade or a dune</td><td>16 ft (5 m)</td><td>5.0 mi (8.0 km)</td><td>5.4 mi (8.6 km)</td></tr>
          <tr><td>A lookout tower</td><td>33 ft (10 m)</td><td>7.0 mi (11.3 km)</td><td>7.6 mi (12.2 km)</td></tr>
          <tr><td>A tenth-floor window</td><td>98 ft (30 m)</td><td>12.2 mi (19.6 km)</td><td><a href="${dist('13.1', 10)}">13.1 mi</a> (21.1 km)</td></tr>
          <tr><td>A lighthouse</td><td>164 ft (50 m)</td><td>15.7 mi (25.2 km)</td><td>17.0 mi (27.3 km)</td></tr>
          <tr><td>A cliff top</td><td>328 ft (100 m)</td><td>22.2 mi (35.7 km)</td><td><a href="${dist('24', 9)}">24.0 mi</a> (38.6 km)</td></tr>
          <tr><td>A skyscraper</td><td>820 ft (250 m)</td><td>35.1 mi (56.4 km)</td><td>37.9 mi (61.0 km)</td></tr>
          <tr><td>A coastal hill</td><td>1,640 ft (500 m)</td><td>49.6 mi (79.8 km)</td><td>53.6 mi (86.3 km)</td></tr>
          <tr><td>The summit of Ben Nevis</td><td>4,413 ft (1,345 m)</td><td>81.4 mi (130.9 km)</td><td><a href="${dist('88', 8)}">88.0 mi</a> (141.6 km)</td></tr>
          <tr><td>A cruising airliner</td><td>32,808 ft (10,000 m)</td><td>221.8 mi (357 km)</td><td><a href="${dist('240', 6)}">239.8 mi</a> (386 km)</td></tr>
        </tbody>
      </table>
      <p>
        From the International Space Station, 250 miles (400 km) up, the horizon runs out to about
        <b>1,425 miles</b> (2,300 km): half of Europe in one glance. That high the short formula
        breaks down and you need the full one, √(h² + 2·R·h).
      </p>

      <h2>To see twice as far, you must climb four times higher</h2>
      <p>
        The square root in the formula is the whole story, and it explains what everyone notices on a
        beach: <b>standing on tiptoe achieves nothing</b>. Because distance grows with the square
        root of height, doubling your horizon means <b>quadrupling</b> your height above the ground.
      </p>
      <p>
        Going from eye level (5 ft 7 in) to a second-floor window (22 ft) takes the horizon from
        3.1 to 6.3 miles. Doubling it again means climbing to 89 ft, and again, to 357 ft. That is
        why lighthouses are built tall and on headlands, and why it takes an aircraft to push the
        horizon out to hundreds of miles.
      </p>

      <h2>Why you can see mountains 60 miles away but not the coast</h2>
      <p>
        Because the horizon is not a wall: it is the point where your line of sight grazes the
        ground. Anything <b>taller</b> than that grazing point pops back into view behind it. To know
        whether two things can see each other, add their two horizons:
      </p>
      <p>
        <b>d ≈ 1.32 × (√h₁ + √h₂)</b> in miles and feet, or <b>3.86 × (√h₁ + √h₂)</b> in kilometres
        and metres.
      </p>
      <p>
        Standing on the beach (3.1 mi of horizon) you can see the top of a 1,640 ft hill (53.6 mi of
        horizon) up to <b>57 miles</b> (91 km) away — while the village at its foot, at sea level,
        has been hidden for the last fifty miles.
      </p>
      <p>
        The extreme case is the <b>world record for the longest photographed line of sight</b>:
        443 km (275 miles) from <b>Pic de Finestrelles</b> (2,826 m, in the Pyrenees) to <b>Pic
        Gaspard</b> (3,883 m, in the Écrins in the Alps), shot by Marc Bret at dawn on 16 July 2016
        (<a href="${RECORD_URL}" target="_blank" rel="noopener">Beyond Horizons</a>). Here is the
        lovely part: pure geometry caps that pair of mountains at <b>412 km</b>. The photograph
        should not exist. With refraction the ceiling rises to <b>446 km</b>. Those 443 km are only
        possible because the air bends light.
      </p>

      <h2>How far the world drops away beyond the horizon</h2>
      <p>
        Another way to look at it: how far the Earth's surface falls below your line of sight. The
        drop is <b>8 inches × d²</b> with the distance in miles (0.0785 m × d² in kilometres):
      </p>
      <table class="equiv-table">
        <thead><tr><th>At this distance…</th><th>The Earth drops by</th></tr></thead>
        <tbody>
          <tr><td>1 mile (1.6 km)</td><td>8 in (20 cm)</td></tr>
          <tr><td>3 miles (4.8 km)</td><td>6 ft (1.8 m)</td></tr>
          <tr><td>6 miles (9.7 km)</td><td>24 ft (7.3 m)</td></tr>
          <tr><td>12 miles (19.3 km)</td><td>96 ft (29 m)</td></tr>
          <tr><td>30 miles (48 km)</td><td>600 ft (183 m)</td></tr>
        </tbody>
      </table>
      <p>
        Hence the classic sight of a ship sailing away and <b>disappearing from the bottom up</b>,
        hull first and mast last. For someone standing on the beach, a yacht with a 33 ft mast is
        still visible — the mast alone — out to about <b>10.7 miles</b> (17 km), more than three
        times as far as your own horizon.
      </p>

      <h2>Draw your horizon</h2>
      <p>Click any of them to see it above, centred on Brighton:</p>
      <table class="equiv-table">
        <thead><tr><th>Looking from</th><th>Horizon</th></tr></thead>
        <tbody>
          <tr><td>The beach (5 ft 7 in)</td><td><a href="${distUrl}">2.9 mi</a> (4.7 km)</td></tr>
          <tr><td>A tenth-floor window (98 ft)</td><td><a href="${dist('13.1', 10)}">13.1 mi</a> (21.1 km)</td></tr>
          <tr><td>A cliff top (328 ft)</td><td><a href="${dist('24', 9)}">24 mi</a> (38.6 km)</td></tr>
          <tr><td>Ben Nevis (4,413 ft)</td><td><a href="${dist('88', 8)}">88 mi</a> (141.6 km)</td></tr>
          <tr><td>An airliner (32,808 ft)</td><td><a href="${dist('240', 6)}">240 mi</a> (386 km)</td></tr>
        </tbody>
      </table>
      <p>
        The circle is a straight-line radius from the centre of the map, so it draws exactly your
        horizon: everything inside it is, in theory, in view. If what you want is the distance
        between two specific points — your window and that mountain — use the
        <a href="/en/measure-distance/">measure a distance</a> tool.
      </p>

      <h2>Frequently asked questions</h2>
      <dl class="faq">
        <dt>How far away is the horizon?</dt>
        <dd>For a person standing on a beach, with their eyes 5 ft 7 in (1.70 m) above the ground,
          the horizon is <a href="${distUrl}">2.9 miles</a> (4.7 km) away by pure geometry, or about
          3.1 miles (5 km) counting the refraction of the air. The higher you look from, the farther
          it goes: 13 miles from a tenth-floor window, 240 miles from an airliner.</dd>

        <dt>What is the formula for the distance to the horizon?</dt>
        <dd>d ≈ 1.22 × √h with the eye height in feet and the distance in miles, or d ≈ 3.57 × √h in
          metres and kilometres. It is the tangent to a sphere of radius 6,371 km. Counting normal
          atmospheric refraction the constants rise to 1.32 and 3.86 — about 8 % farther.</dd>

        <dt>Why can you see farther from higher up?</dt>
        <dd>Because the horizon is the point where your line of sight grazes the curved surface of
          the Earth, and the higher you are, the longer it takes to graze it. It grows with the
          square root of height, so seeing twice as far means climbing four times higher.</dd>

        <dt>How far can you see from a plane?</dt>
        <dd>At an airliner's cruising altitude, around 33,000 ft (10,000 m), the horizon is about
          240 miles (386 km) away — 222 miles without refraction. From the International Space
          Station, 250 miles up, it reaches about 1,425 miles (2,300 km).</dd>

        <dt>Why can you see mountains much farther than the horizon?</dt>
        <dd>Because anything that rises above the grazing point comes back into view. Adding the two
          horizons, d ≈ 1.32 × (√h₁ + √h₂) in feet and miles, a 1,640 ft hill is visible from the
          beach at 57 miles. The photographed record is 443 km (275 miles), from Pic de Finestrelles
          in the Pyrenees to Pic Gaspard in the Alps.</dd>

        <dt>Why do ships disappear from the bottom up?</dt>
        <dd>Because the sea surface drops away from your line of sight by roughly 8 inches times the
          distance in miles squared. The hull goes first and the mast last: a yacht with a 33 ft mast
          still shows above the water out to about 10.7 miles, even though your own horizon is only
          3 miles away.</dd>
      </dl>
      <p>
        Want to keep playing with distances? See <a href="/en/how-long-is-a-nautical-mile/">how long
        a nautical mile is</a>, <a href="/en/how-long-is-a-marathon/">how long a marathon is</a>, or
        open the <a href="/en/distances/">distances tool</a> and draw your own. And if areas are more
        your thing, there is the <a href="/en/">Hectareometer</a>.
      </p>`;
  return {
    section: 'distancias', lang: 'en', key: 'horizonte', ha: 0,
    family: 'distancias', published: '2026-08-11', modified: '2026-08-11',
    slug: 'how-far-away-is-the-horizon',
    path: HORIZON_ALTERNATES.en, alternates: HORIZON_ALTERNATES,
    dist: 2.9, distUnit: 'mi',
    presetExtra: ' var PRESET_ZOOM = 12; var PRESET_LAT = 50.8198; var PRESET_LON = -0.1372;',
    title: 'How far away is the horizon? The formula and a map | Hectareometer',
    description: 'From the beach the horizon is only 2.9 miles (4.7 km) away. The formula (1.22 × the square root of your height), a table by height, why mountains show up 60 miles out, and your horizon drawn to scale on a map.',
    h1: 'How far away is the horizon?',
    intro,
    question: 'How far away is the horizon?',
    answer: 'For a person standing on a beach, with their eyes 5 ft 7 in (1.70 m) above the ground, the horizon is 2.9 miles (4.7 km) away by pure geometry, or about 3.1 miles (5 km) counting refraction. The formula is d ≈ 1.22 × √h with the eye height in feet.',
    faqs: [
      { q: 'How far away is the horizon?', a: 'For a person standing on a beach, with their eyes 5 ft 7 in (1.70 m) above the ground, the horizon is 2.9 miles (4.7 km) away by pure geometry, or about 3.1 miles (5 km) counting the refraction of the air. The higher you look from, the farther it goes: 13 miles from a tenth-floor window, 240 miles from an airliner.' },
      { q: 'What is the formula for the distance to the horizon?', a: 'd ≈ 1.22 × √h with the eye height in feet and the distance in miles, or d ≈ 3.57 × √h in metres and kilometres. It is the tangent to a sphere of radius 6,371 km. Counting normal atmospheric refraction the constants rise to 1.32 and 3.86 — about 8 % farther.' },
      { q: 'Why can you see farther from higher up?', a: 'Because the horizon is the point where your line of sight grazes the curved surface of the Earth, and the higher you are, the longer it takes to graze it. It grows with the square root of height, so seeing twice as far means climbing four times higher.' },
      { q: 'How far can you see from a plane?', a: "At an airliner's cruising altitude, around 33,000 ft (10,000 m), the horizon is about 240 miles (386 km) away — 222 miles without refraction. From the International Space Station, 250 miles up, it reaches about 1,425 miles (2,300 km)." },
      { q: 'Why can you see mountains much farther than the horizon?', a: 'Because anything that rises above the grazing point comes back into view. Adding the two horizons, d ≈ 1.32 × (√h₁ + √h₂) in feet and miles, a 1,640 ft hill is visible from the beach at 57 miles. The photographed record is 443 km (275 miles), from Pic de Finestrelles in the Pyrenees to Pic Gaspard in the Alps.' },
      { q: 'Why do ships disappear from the bottom up?', a: 'Because the sea surface drops away from your line of sight by roughly 8 inches times the distance in miles squared. The hull goes first and the mast last: a yacht with a 33 ft mast still shows above the water out to about 10.7 miles, even though your own horizon is only 3 miles away.' },
    ],
    linkLabel: 'How far away is the horizon?',
  };
}

// ---- HUB · Unidades de distancia ------------------------------------------
//
// Hub de la serie «El origen de las unidades» (bloque B, distancias). No es
// una sección: es un artículo bilingüe normal de DIST_ARTICLES, así que no
// toca navbar ni footer. Los spokes (milla, metro, pie, legua) se irán
// enlazando desde la tabla a medida que se publiquen; hasta entonces cada
// fila apunta al conversor con la unidad precargada.
//
// Datos validados 2026-08-27 (web):
// - Milla romana: mille passus = 1.000 pasos dobles = 5.000 pies romanos
//   ≈ 1.479 m. https://en.wikipedia.org/wiki/Mile
// - Milla terrestre: el estatuto de 1593 (35 Eliz. I c. 6) la fijó en 8
//   furlongs de 40 perchas de 16 pies y medio = 5.280 pies, en vez de recortar
//   la percha 1/11 — habría equivalido a una subida de impuestos sobre las
//   tierras medidas en perchas desde Enrique VIII. Su valor exacto de
//   1.609,344 m es de 1959. https://en.wikipedia.org/wiki/Mile
// - Metro: 1791, la diezmillonésima parte del cuadrante del meridiano de
//   París; Delambre y Méchain lo midieron entre 1792 y 1798 (Dunkerque-
//   Barcelona). El cuadrante real mide ~10.001.966 m, así que el metro se
//   quedó ~0,2 mm corto. Definición actual: 1/299.792.458 de segundo luz
//   (17ª CGPM, 1983).
//   https://en.wikipedia.org/wiki/Arc_measurement_of_Delambre_and_M%C3%A9chain
// - Yarda/pie/pulgada: exactos desde el International Yard and Pound
//   Agreement (1 jul 1959): 1 yd = 0,9144 m. El «US survey foot»
//   (0,30480061 m) se retiró el 1 de enero de 2023 (NIST).
//   https://www.nist.gov/news-events/news/2023/01/new-years-eve-2023-marked-retirement-us-survey-foot
// - Pulgada de tres granos de cebada: decreto de Eduardo II (1324); la yarda
//   del brazo de Enrique I la cuenta Guillermo de Malmesbury, y la coletilla
//   de la nariz es un añadido de siglos después.
// - Legua castellana: 20.000 pies castellanos = 5.572,7 m; pie castellano
//   (de Burgos) 0,278635 m; vara 0,835905 m.
//   https://es.wikipedia.org/wiki/Legua
// - España adoptó el sistema métrico por la Ley de Pesas y Medidas de 19 de
//   julio de 1849 (Isabel II); la obligatoriedad general, prevista para 1860,
//   se aplazó siete veces y la implantación real se alargó hasta ~1880.
//   https://www.e-medida.es/numero-25/175-aniversario-de-la-adopcion-del-sistema-metrico-decimal-por-espana/
const DISTANCE_UNITS_ALTERNATES = {
  es: '/unidades-de-distancia/',
  en: '/en/distance-units/',
};

function distanceUnitsArticle(lang) {
  const es = lang === 'es';
  if (es) {
  const conv = '/kilometros-a-millas/';
  const intro = `      <p>
        Un kilómetro son mil metros. Una milla son 1.609,344 metros. La primera cifra es redonda
        porque alguien la eligió a propósito; la segunda es fea porque no la eligió nadie: se fue
        acumulando durante dos mil años, desde los pasos de un legionario romano hasta un tratado
        firmado en 1959. Esa diferencia —medir con el cuerpo y con el trabajo, o medir con el
        planeta— es toda la historia de las unidades de distancia.
      </p>
      <p>
        El mapa de arriba dibuja <b>una milla</b> de radio. Compárala con
        <a href="/distancias/?d=1&u=km&lat=40.4168&lon=-3.7038&z=13">un kilómetro</a>: la milla es
        un 61 % más larga, y esa es la razón de que las distancias de las películas, las carreras y
        los mapas anglosajones nunca cuadren a la primera. Si solo quieres el número, el
        <a href="${conv}">conversor de distancias</a> lo hace al instante.
      </p>

      <h2>Todas las unidades de distancia, de un vistazo</h2>
      <p>
        Cada fila lleva a la conversión ya hecha o al artículo que la cuenta entera:
      </p>
      <table class="equiv-table">
        <thead><tr><th>Unidad</th><th>Cuánto es</th><th>De dónde sale</th></tr></thead>
        <tbody>
          <tr><td><a href="/origen-del-metro/">Metro</a></td><td>la base del SI</td><td>La diezmillonésima parte del cuadrante del meridiano de París (1791)</td></tr>
          <tr><td><a href="/distancias/?d=1&u=km&lat=40.4168&lon=-3.7038&z=13">Kilómetro</a></td><td>1.000 m</td><td>Mil metros: prefijo griego, decisión de despacho</td></tr>
          <tr><td><a href="${conv}?d=1&u=cm">Centímetro</a></td><td>0,01 m</td><td>La centésima parte del metro</td></tr>
          <tr><td><a href="/que-es-una-milla/">Milla</a></td><td>1.609,344 m</td><td>Los mil pasos dobles del legionario romano, estirados por un estatuto de 1593</td></tr>
          <tr><td><a href="/cuanto-es-una-milla-nautica/">Milla náutica</a></td><td>1.852 m</td><td>Un minuto de arco de meridiano</td></tr>
          <tr><td><a href="${conv}?d=1&u=yd">Yarda</a></td><td>0,9144 m</td><td>Se dice que el brazo de Enrique I; exacta desde 1959</td></tr>
          <tr><td><a href="/de-donde-viene-el-pie/">Pie</a></td><td>0,3048 m</td><td>Un pie de verdad, y cada reino tenía el suyo</td></tr>
          <tr><td><a href="${conv}?d=1&u=in">Pulgada</a></td><td>2,54 cm</td><td>Tres granos de cebada puestos en fila (Eduardo II, 1324)</td></tr>
          <tr><td><a href="${conv}?d=201.168&u=m">Furlong</a></td><td>201,168 m</td><td>El surco que araba una yunta antes de descansar</td></tr>
          <tr><td><a href="/cuanto-es-una-legua/">Legua castellana</a></td><td>5.572,7 m</td><td>Lo que se anda en una hora: 20.000 pies castellanos</td></tr>
          <tr><td><a href="${conv}?d=0.835905&u=m">Vara castellana</a></td><td>0,835905 m</td><td>Tres pies castellanos; la usaban los sastres y los albañiles</td></tr>
          <tr><td>Año luz</td><td>9,46 billones de km</td><td>Lo que recorre la luz en un año: es una distancia, no un tiempo</td></tr>
        </tbody>
      </table>

      <h2>Primero medimos con el cuerpo</h2>
      <p>
        El pie, la pulgada, el codo, la braza, el palmo y el paso son todos lo mismo: una parte del
        cuerpo convertida en regla. Tenía una ventaja enorme —la regla la llevas puesta— y un
        defecto fatal: <b>no hay dos cuerpos iguales</b>. Cada reino, cada gremio y a veces cada
        ciudad tenía su propio pie, y comerciar entre ellos era una discusión permanente.
      </p>
      <p>
        Los intentos de arreglarlo son deliciosamente artesanales. En <b>1324</b>, un decreto de
        Eduardo II de Inglaterra define la pulgada como <b>tres granos de cebada</b> «secos y
        redondos» puestos en fila, doce pulgadas el pie y tres pies la yarda. El grano de cebada
        sigue vivo donde menos te lo esperas: los números de calzado británicos y estadounidenses
        avanzan de un tercio de pulgada en un tercio de pulgada, que es exactamente un grano de
        cebada. Los dieciséis hombres a los que un manual de 1535 mandaba poner el pie izquierdo en
        fila a la salida de misa, y por qué el pie oficial es más largo que el pie de casi
        cualquiera, están en <a href="/de-donde-viene-el-pie/">de dónde viene el pie</a>.
      </p>
      <p>
        De la yarda se cuenta que Enrique I la fijó con la medida de su propio brazo. Guillermo de
        Malmesbury, cronista del siglo XII, sí escribió que se usó «la medida de su brazo» para
        corregir las varas falsas de los comerciantes; lo de la punta de la nariz al dedo pulgar es
        un adorno que aparece siglos más tarde. La leyenda es mejor que el dato, como casi siempre.
      </p>

      <h2>Después, con el trabajo</h2>
      <p>
        La otra familia de unidades no mide el cuerpo, mide el <b>esfuerzo</b>. El
        <b>furlong</b> (201,168 m) es el <i>furrow long</i>: el surco que una yunta de bueyes araba
        antes de necesitar descansar. La <b>legua</b> es lo que una persona anda en una hora. Y la
        <b>milla</b> son mil pasos: <i>mille passus</i>, mil pasos dobles de un legionario romano,
        unos <b>1.479 metros</b>. Son unidades de tiempo y de fatiga disfrazadas de longitud, y por
        eso ninguna es redonda.
      </p>

      <h2>La milla: por qué mide 1.609 metros y no 1.500</h2>
      <p>
        La milla romana eran 5.000 pies. La milla inglesa mide 5.280. Los 280 pies de diferencia
        son uno de los mejores ejemplos de la historia de cómo una unidad se tuerce por motivos
        que no tienen nada que ver con medir.
      </p>
      <p>
        En la Inglaterra del siglo XVI la tierra se medía en <b>perchas</b> (16 pies y medio) y en
        furlongs (40 perchas, 660 pies). Todas las escrituras, todos los catastros y todos los
        impuestos sobre la tierra desde Enrique VIII estaban expresados en esas unidades. Cuando el
        Parlamento quiso cuadrar la milla con el furlong en <b>1593</b>, tenía dos opciones: acortar
        la percha una onceava parte —lo que habría hecho que todas las fincas del reino
        <i>midieran más perchas</i>, es decir, una subida encubierta de impuestos— o estirar la
        milla. Estiró la milla. El estatuto dice que «una milla contendrá ocho furlongs, cada
        furlong cuarenta perchas, y cada percha contendrá dieciséis pies y medio»: 8 × 40 × 16,5 =
        <b>5.280 pies</b>.
      </p>
      <p>
        Es decir: la milla mide lo que mide porque en 1593 salía más barato cambiar la milla que
        volver a medir Inglaterra. Su valor exacto en metros, <b>1.609,344</b>, no llegó hasta
        1959. La historia entera —la milla romana, la escocesa, la castellana y la del atletismo—
        está en <a href="/que-es-una-milla/">qué es una milla</a>.
      </p>

      <h2>El metro: la primera vez que medimos con el planeta</h2>
      <p>
        En 1791, en plena Revolución, la Academia de Ciencias francesa decidió que la nueva unidad
        no saldría del cuerpo de ningún rey, sino de la Tierra: el metro sería la
        <b>diezmillonésima parte del cuadrante del meridiano</b> que va del Polo Norte al ecuador
        pasando por París. Una unidad que cualquiera, en cualquier país, pudiera reconstruir con
        solo mirar el planeta.
      </p>
      <p>
        Faltaba medirlo. Jean-Baptiste Delambre y Pierre Méchain salieron en <b>1792</b> a
        triangular el arco entre <b>Dunkerque y Barcelona</b>, y tardaron <b>siete años</b>, con
        una guerra y el Terror de por medio; a Méchain lo detuvieron por espía más de una vez.
        Méchain cometió además un error en las primeras mediciones, lo descubrió, no se atrevió a
        contarlo y pasó el resto de su vida intentando taparlo. Murió en 1804, de fiebre amarilla,
        volviendo a medir.
      </p>
      <p>
        El resultado: el cuadrante real mide unos <b>10.001.966 metros</b>, así que el metro se
        quedó <b>unos 0,2 milímetros corto</b>. Ese error diminuto sigue dentro de la unidad hoy,
        porque cada redefinición posterior se hizo para conservar la longitud existente, no para
        corregirla. Desde <b>1983</b> el metro es la distancia que recorre la luz en el vacío en
        <b>1/299.792.458 de segundo</b>: la definición más precisa jamás usada, calibrada para
        seguir teniendo el error de Méchain. La historia entera —el péndulo que estuvo a punto de
        ganar, los siete años de triangulación y los dos españoles que firmaron el patrón— está en
        <a href="/origen-del-metro/">el origen del metro</a>.
      </p>

      <h2>El pie, la pulgada y la yarda son métricos desde 1959</h2>
      <p>
        Aquí está la ironía que casi nadie sabe: las unidades imperiales <b>se definen en metros</b>.
        El <b>acuerdo internacional de la yarda y la libra</b>, firmado el 1 de julio de 1959 por
        Estados Unidos, Reino Unido, Canadá, Australia, Nueva Zelanda y Sudáfrica, fijó la yarda en
        <b>0,9144 metros exactos</b>. De ahí salen, por pura aritmética, todas las demás:
      </p>
      <table class="equiv-table">
        <thead><tr><th>Unidad</th><th>Valor exacto</th></tr></thead>
        <tbody>
          <tr><td>1 yarda</td><td>0,9144 m</td></tr>
          <tr><td>1 pie (1/3 de yarda)</td><td>0,3048 m</td></tr>
          <tr><td>1 pulgada (1/36 de yarda)</td><td>0,0254 m = 2,54 cm</td></tr>
          <tr><td>1 milla (1.760 yardas)</td><td>1.609,344 m</td></tr>
        </tbody>
      </table>
      <p>
        Antes de 1959 el pie estadounidense y el británico no medían exactamente lo mismo: se
        diferenciaban en unas dos millonésimas partes, irrelevante para una mesa y muy relevante
        para un catastro. Estados Unidos mantuvo su viejo <i>US survey foot</i> (0,30480061 m) para
        topografía durante seis décadas más, y solo lo <b>jubiló el 1 de enero de 2023</b>. Es
        decir: la última unidad de longitud precientífica del mundo occidental murió hace tres
        años.
      </p>

      <h2>La legua, la vara y por qué España tardó tanto</h2>
      <p>
        España tuvo su propia familia de unidades corporales y agrarias, encabezada por el
        <b>pie castellano</b> o pie de Burgos (0,278635 m, bastante más corto que el inglés). Tres
        pies hacían una <b>vara</b> (0,835905 m), la unidad con la que se compraba la tela y se
        levantaban las casas. Y 20.000 pies castellanos hacían una <b>legua</b>:
        <b>5.572,7 metros</b>, la distancia que se suponía que una persona andaba en una hora. Las
        botas de siete leguas del cuento cubrían, por tanto, unos 39 kilómetros de una zancada.
      </p>
      <p>
        España fue de los primeros países del mundo en adoptar el metro: la <b>Ley de Pesas y
        Medidas del 19 de julio de 1849</b>, sancionada por Isabel II, lo hizo legal en todos los
        dominios españoles. Otra cosa fue usarlo. La obligatoriedad general estaba prevista para
        <b>1860</b> y se aplazó <b>siete veces</b>; la implantación real se arrastró hasta cerca de
        <b>1880</b>, entre resistencia popular, falta de patrones y siglos de costumbre. Por eso
        todavía hoy se compran fincas en fanegas y se cuentan caminos en leguas en media España.
      </p>

      <h2>La milla náutica: la única que le salió bien al planeta</h2>
      <p>
        Mientras el metro se peleaba con el meridiano, los marinos ya llevaban siglos usando una
        unidad sacada del mismo sitio y mucho más práctica: la
        <a href="/cuanto-es-una-milla-nautica/"><b>milla náutica</b></a> es
        <b>un minuto de arco</b> de meridiano. Eso significa que 60 millas náuticas son un grado de
        latitud, y que un navegante puede leer distancias directamente en la carta sin convertir
        nada. Desde 1929 vale <b>1.852 metros exactos</b>: un 15 % más que la milla terrestre. Un
        nudo es, simplemente, una milla náutica por hora.
      </p>

      <h2>Y esto, ¿cuánto es en cosas reales?</h2>
      <p>
        Las unidades se entienden mejor puestas encima de algo que conoces. Aquí tienes las
        distancias de este artículo convertidas en cosas:
        <a href="/cuanto-mide-un-maraton/">un maratón</a> son 42,195 km, que en el sistema que lo
        inventó son 26 millas y 385 yardas;
        <a href="/cuanto-son-10000-pasos/">10.000 pasos</a> son unos 7,5 km, o 4,7 millas;
        y <a href="/a-que-distancia-esta-el-horizonte/">el horizonte</a>, desde la playa, está a
        4,7 km, que son 2,5 millas náuticas: la distancia a la que un barco desaparece.
      </p>

      <h2>Preguntas frecuentes sobre las unidades de distancia</h2>
      <dl class="faq">
        <dt>¿Cuáles son las unidades de distancia?</dt>
        <dd>En el sistema métrico, el <b>metro</b> y sus múltiplos (kilómetro, centímetro,
          milímetro). En el sistema anglosajón, la <a href="${conv}?d=1&u=mi">milla</a> (1.609,344
          m), la <a href="${conv}?d=1&u=yd">yarda</a> (0,9144 m), el
          <a href="${conv}?d=1&u=ft">pie</a> (0,3048 m) y la
          <a href="${conv}?d=1&u=in">pulgada</a> (2,54 cm). En navegación se usa la
          <a href="/cuanto-es-una-milla-nautica/">milla náutica</a> (1.852 m), y en astronomía el
          año luz (9,46 billones de km).</dd>

        <dt>¿Por qué la milla mide 1.609 metros?</dt>
        <dd>Porque un estatuto inglés de 1593 la fijó en ocho furlongs de cuarenta perchas de
          dieciséis pies y medio: 5.280 pies. El Parlamento prefirió estirar la milla (la romana
          eran 5.000 pies) antes que acortar la percha, porque todas las escrituras y todos los
          impuestos sobre la tierra estaban medidos en perchas y furlongs. Su valor exacto en
          metros, 1.609,344, es de 1959.</dd>

        <dt>¿De dónde viene el metro?</dt>
        <dd>De la Tierra. En 1791 la Academia de Ciencias francesa lo definió como la
          diezmillonésima parte del cuadrante del meridiano que pasa por París, y Delambre y
          Méchain tardaron siete años (1792-1798) en medir el arco entre Dunkerque y Barcelona. Se
          equivocaron: el cuadrante real mide unos 10.001.966 metros, así que el metro salió unos
          0,2 mm corto, y ese error sigue dentro de la unidad.</dd>

        <dt>¿Es verdad que las unidades imperiales se definen en metros?</dt>
        <dd>Sí. Desde el acuerdo internacional de la yarda y la libra de 1959, una yarda son
          0,9144 metros <i>exactos</i>, y de ahí salen el pie (0,3048 m), la pulgada (2,54 cm) y la
          milla (1.609,344 m). Estados Unidos mantuvo un pie topográfico ligeramente distinto hasta
          que lo retiró el 1 de enero de 2023.</dd>

        <dt>¿Cuánto es una legua?</dt>
        <dd>La <a href="/cuanto-es-una-legua/">legua castellana</a> son 5.572,7 metros, es decir,
          20.000 pies castellanos: la distancia que se suponía que una persona andaba en una hora.
          Cada reino tenía la suya, así que la cifra varía según la época y el lugar.</dd>

        <dt>¿Cuándo adoptó España el sistema métrico?</dt>
        <dd>Por la Ley de Pesas y Medidas del 19 de julio de 1849, una de las primeras del mundo
          fuera de Francia. La obligatoriedad general, prevista para 1860, se aplazó siete veces y
          la implantación real se alargó hasta cerca de 1880.</dd>
      </dl>
      <p>
        ¿Quieres el número y ya? Usa el <a href="${conv}">conversor de distancias</a>. ¿Quieres
        verlo? Escribe una distancia en la
        <a href="/distancias/">herramienta de distancias</a> y se dibuja a escala sobre tu ciudad,
        o <a href="/medir-distancias/">mide una distancia</a> punto a punto en el mapa. Y si lo
        tuyo son las superficies, tienes el <a href="/">Hectareómetro</a> y el
        <a href="/hectareas-a-metros-cuadrados/">conversor de superficies</a>.
      </p>`;
  return {
    section: 'distancias', lang: 'es', key: 'unidades-distancia', ha: 0,
    family: 'distancias', published: '2026-08-25', modified: '2026-10-04',
    slug: 'unidades-de-distancia',
    path: DISTANCE_UNITS_ALTERNATES.es, alternates: DISTANCE_UNITS_ALTERNATES,
    dist: 1, distUnit: 'mi',
    presetExtra: ' var PRESET_ZOOM = 13; var PRESET_LAT = 40.4168; var PRESET_LON = -3.7038;',
    title: 'Unidades de distancia: metro, milla, pie, legua y de dónde vienen | Hectareómetro',
    description: 'Un kilómetro son mil metros y una milla 1.609,344: una cifra la eligió alguien y la otra no. La tabla de todas las unidades de distancia, el error de 0,2 mm que sigue dentro del metro y por qué la milla mide lo que mide.',
    h1: 'Del pie al metro: por qué medimos las distancias como las medimos',
    intro,
    question: '¿Cuáles son las unidades de distancia?',
    answer: 'En el sistema métrico, el metro y sus múltiplos (kilómetro, centímetro, milímetro). En el sistema anglosajón, la milla (1.609,344 m), la yarda (0,9144 m), el pie (0,3048 m) y la pulgada (2,54 cm). En navegación se usa la milla náutica (1.852 m), y en astronomía el año luz.',
    faqs: [
      { q: '¿Cuáles son las unidades de distancia?', a: 'En el sistema métrico, el metro y sus múltiplos (kilómetro, centímetro, milímetro). En el sistema anglosajón, la milla (1.609,344 m), la yarda (0,9144 m), el pie (0,3048 m) y la pulgada (2,54 cm). En navegación se usa la milla náutica (1.852 m), y en astronomía el año luz (9,46 billones de km).' },
      { q: '¿Por qué la milla mide 1.609 metros?', a: 'Porque un estatuto inglés de 1593 la fijó en ocho furlongs de cuarenta perchas de dieciséis pies y medio: 5.280 pies. El Parlamento prefirió estirar la milla (la romana eran 5.000 pies) antes que acortar la percha, porque todas las escrituras y todos los impuestos sobre la tierra estaban medidos en perchas y furlongs. Su valor exacto en metros, 1.609,344, es de 1959.' },
      { q: '¿De dónde viene el metro?', a: 'De la Tierra. En 1791 la Academia de Ciencias francesa lo definió como la diezmillonésima parte del cuadrante del meridiano que pasa por París, y Delambre y Méchain tardaron siete años (1792-1798) en medir el arco entre Dunkerque y Barcelona. Se equivocaron: el cuadrante real mide unos 10.001.966 metros, así que el metro salió unos 0,2 mm corto, y ese error sigue dentro de la unidad.' },
      { q: '¿Es verdad que las unidades imperiales se definen en metros?', a: 'Sí. Desde el acuerdo internacional de la yarda y la libra de 1959, una yarda son 0,9144 metros exactos, y de ahí salen el pie (0,3048 m), la pulgada (2,54 cm) y la milla (1.609,344 m). Estados Unidos mantuvo un pie topográfico ligeramente distinto hasta que lo retiró el 1 de enero de 2023.' },
      { q: '¿Cuánto es una legua?', a: 'La legua castellana son 5.572,7 metros, es decir, 20.000 pies castellanos: la distancia que se suponía que una persona andaba en una hora. Cada reino tenía la suya, así que la cifra varía según la época y el lugar.' },
      { q: '¿Cuándo adoptó España el sistema métrico?', a: 'Por la Ley de Pesas y Medidas del 19 de julio de 1849, una de las primeras del mundo fuera de Francia. La obligatoriedad general, prevista para 1860, se aplazó siete veces y la implantación real se alargó hasta cerca de 1880.' },
    ],
    linkLabel: 'Las unidades de distancia',
  };
  }
  const conv = '/en/kilometers-to-miles/';
  const intro = `      <p>
        A kilometre is a thousand metres. A mile is 1,609.344 metres. The first number is round
        because somebody chose it; the second one is ugly because nobody did: it piled up over two
        thousand years, from the paces of a Roman legionary to a treaty signed in 1959. That
        difference — measuring with the body and with work, or measuring with the planet — is the
        whole history of distance units.
      </p>
      <p>
        The map above draws a <b>one-mile</b> radius. Compare it with
        <a href="/en/distances/?d=1&u=km&lat=51.5074&lon=-0.1278&z=13">one kilometre</a>: the mile
        is 61% longer, which is why distances in foreign films, races and road signs never quite
        line up. If all you want is the number, the <a href="${conv}">distance converter</a> does it
        instantly.
      </p>

      <h2>Every distance unit at a glance</h2>
      <p>
        Each row goes to the conversion already worked out, or to the article that tells the whole
        story:
      </p>
      <table class="equiv-table">
        <thead><tr><th>Unit</th><th>How long</th><th>Where it comes from</th></tr></thead>
        <tbody>
          <tr><td><a href="/en/origin-of-the-metre/">Metre</a></td><td>the SI base unit</td><td>One ten-millionth of the quadrant of the Paris meridian (1791)</td></tr>
          <tr><td><a href="/en/distances/?d=1&u=km&lat=51.5074&lon=-0.1278&z=13">Kilometre</a></td><td>1,000 m</td><td>A thousand metres: a Greek prefix and a committee decision</td></tr>
          <tr><td><a href="${conv}?d=1&u=cm">Centimetre</a></td><td>0.01 m</td><td>One hundredth of a metre</td></tr>
          <tr><td><a href="/en/what-is-a-mile/">Mile</a></td><td>1,609.344 m</td><td>The thousand double paces of a Roman legionary, stretched by a statute of 1593</td></tr>
          <tr><td><a href="/en/how-long-is-a-nautical-mile/">Nautical mile</a></td><td>1,852 m</td><td>One minute of arc of a meridian</td></tr>
          <tr><td><a href="${conv}?d=1&u=yd">Yard</a></td><td>0.9144 m</td><td>Said to be the arm of Henry I; exact since 1959</td></tr>
          <tr><td><a href="/en/where-the-foot-comes-from/">Foot</a></td><td>0.3048 m</td><td>An actual foot, and every kingdom had its own</td></tr>
          <tr><td><a href="${conv}?d=1&u=in">Inch</a></td><td>2.54 cm</td><td>Three barleycorns laid end to end (Edward II, 1324)</td></tr>
          <tr><td><a href="${conv}?d=201.168&u=m">Furlong</a></td><td>201.168 m</td><td>The furrow an ox team ploughed before resting</td></tr>
          <tr><td><a href="${conv}?d=5.5727&u=km">League</a></td><td>~5,572 m</td><td>How far a person walks in an hour — every kingdom had its own</td></tr>
          <tr><td><a href="${conv}?d=20.1168&u=m">Chain</a></td><td>20.1168 m</td><td>Gunter's surveying chain, 22 yards: still the length of a cricket pitch</td></tr>
          <tr><td>Light year</td><td>9.46 trillion km</td><td>How far light travels in a year: it is a distance, not a time</td></tr>
        </tbody>
      </table>

      <h2>First we measured with the body</h2>
      <p>
        The foot, the inch, the cubit, the fathom, the span and the pace are all the same idea: a
        body part turned into a ruler. It had one huge advantage — you always have the ruler with
        you — and one fatal flaw: <b>no two bodies are the same</b>. Every kingdom, every guild and
        sometimes every town had its own foot, and trading between them was a permanent argument.
      </p>
      <p>
        The attempts to fix it are wonderfully homemade. In <b>1324</b> a decree of Edward II
        defined the inch as <b>three barleycorns</b>, "dry and round", laid end to end; twelve
        inches to the foot, three feet to the yard. The barleycorn is still alive where you would
        least expect it: British and American shoe sizes go up one third of an inch at a time,
        which is exactly one barleycorn. The sixteen men a 1535 manual told you to line up outside
        church, and why the official foot is longer than almost anybody's foot, are in
        <a href="/en/where-the-foot-comes-from/">where the foot comes from</a>.
      </p>
      <p>
        As for the yard, the story goes that Henry I fixed it with the length of his own arm.
        William of Malmesbury, a twelfth-century chronicler, did write that "the measure of his arm"
        was used to correct the false ells of traders; the bit about the tip of his nose to his
        thumb is an embellishment added centuries later. The legend beats the record, as usual.
      </p>

      <h2>Then we measured with work</h2>
      <p>
        The other family of units does not measure the body, it measures <b>effort</b>. The
        <b>furlong</b> (201.168 m) is the <i>furrow long</i>: the furrow an ox team could plough
        before needing a rest. The <b>league</b> is how far a person walks in an hour. And the
        <b>mile</b> is a thousand paces: <i>mille passus</i>, a thousand double paces of a Roman
        legionary, about <b>1,479 metres</b>. They are units of time and tiredness dressed up as
        length, which is why none of them is round.
      </p>

      <h2>The mile: why it is 5,280 feet and not 5,000</h2>
      <p>
        The Roman mile was 5,000 feet. The English mile is 5,280. Those 280 extra feet are one of
        the finest examples in history of a unit being bent for reasons that have nothing to do
        with measuring.
      </p>
      <p>
        In sixteenth-century England land was measured in <b>rods</b> (16½ feet) and furlongs
        (40 rods, 660 feet). Every deed, every survey and every land tax since Henry VIII was
        written in those units. When Parliament decided to reconcile the mile with the furlong in
        <b>1593</b>, it had two options: shorten the rod by one eleventh — which would have made
        every estate in the kingdom <i>measure more rods</i>, a tax rise by the back door — or
        stretch the mile. It stretched the mile. The statute reads: "A Mile shall contain eight
        Furlongs, every Furlong forty Poles, and every Pole shall contain sixteen Foot and an
        half": 8 × 40 × 16.5 = <b>5,280 feet</b>.
      </p>
      <p>
        In other words, the mile is the length it is because in 1593 it was cheaper to change the
        mile than to re-measure England. Its exact metric value, <b>1,609.344 m</b>, only arrived in
        1959. The whole story — the Roman mile, the Scots mile, the Irish mile and the one they
        still race — is in <a href="/en/what-is-a-mile/">what is a mile</a>.
      </p>

      <h2>The metre: the first time we measured with the planet</h2>
      <p>
        In 1791, in the middle of the Revolution, the French Academy of Sciences decided the new
        unit would not come from any king's body but from the Earth: the metre would be
        <b>one ten-millionth of the quadrant of the meridian</b> running from the North Pole to the
        equator through Paris. A unit that anyone, anywhere, could rebuild just by looking at the
        planet.
      </p>
      <p>
        It still had to be measured. Jean-Baptiste Delambre and Pierre Méchain set out in
        <b>1792</b> to triangulate the arc between <b>Dunkirk and Barcelona</b>, and it took them
        <b>seven years</b>, through a war and the Terror; Méchain was arrested as a spy more than
        once. He also made an error in his early measurements, spotted it, could not bring himself
        to admit it, and spent the rest of his life trying to paper over it. He died in 1804 of
        yellow fever, out measuring again.
      </p>
      <p>
        The result: the real quadrant is about <b>10,001,966 metres</b>, so the metre came out
        <b>roughly 0.2 mm short</b>. That tiny error is still inside the unit today, because every
        later redefinition was made to preserve the existing length rather than fix it. Since
        <b>1983</b> the metre is the distance light travels in a vacuum in
        <b>1/299,792,458 of a second</b>: the most precise definition ever used, calibrated to keep
        Méchain's mistake. The whole story — the pendulum that nearly won, the seven years of
        triangulation and the delegates who signed off the standard — is in
        <a href="/en/origin-of-the-metre/">the origin of the metre</a>.
      </p>

      <h2>Feet, inches and yards have been metric since 1959</h2>
      <p>
        Here is the irony almost nobody knows: imperial units <b>are defined in metres</b>. The
        <b>International Yard and Pound Agreement</b>, signed on 1 July 1959 by the United States,
        the United Kingdom, Canada, Australia, New Zealand and South Africa, set the yard at
        <b>exactly 0.9144 metres</b>. Everything else follows by arithmetic:
      </p>
      <table class="equiv-table">
        <thead><tr><th>Unit</th><th>Exact value</th></tr></thead>
        <tbody>
          <tr><td>1 yard</td><td>0.9144 m</td></tr>
          <tr><td>1 foot (1/3 yard)</td><td>0.3048 m</td></tr>
          <tr><td>1 inch (1/36 yard)</td><td>0.0254 m = 2.54 cm</td></tr>
          <tr><td>1 mile (1,760 yards)</td><td>1,609.344 m</td></tr>
        </tbody>
      </table>
      <p>
        Before 1959 the American and British feet were not quite the same: they differed by about
        two parts per million, irrelevant for a table and very relevant for a land survey. The
        United States kept its old <i>US survey foot</i> (0.30480061 m) for surveying for six more
        decades and only <b>retired it on 1 January 2023</b>. The last pre-scientific unit of length
        in the Western world died three years ago.
      </p>

      <h2>The league, and the units that refused to die</h2>
      <p>
        The league is the unit of fairy tales and sea stories: seven-league boots, Twenty Thousand
        Leagues Under the Sea. It was never one length. The Castilian league was 20,000 Castilian
        feet, <b>5,572.7 metres</b>; the old English land league was three miles, about 4,828 m.
        What they had in common was the definition: roughly an hour's walk.
      </p>
      <p>
        Spain, incidentally, was one of the first countries in the world to adopt the metre, by the
        Weights and Measures Act of <b>19 July 1849</b>. Using it was another matter: general
        compulsion was set for <b>1860</b> and postponed <b>seven times</b>, and real adoption
        dragged on until around <b>1880</b>. Units built on habit take generations to die — which is
        exactly what the United States has been demonstrating ever since.
      </p>

      <h2>The nautical mile: the one that got the planet right</h2>
      <p>
        While the metre was wrestling with the meridian, sailors had been using a unit taken from
        the very same place, and a far more practical one: the
        <a href="/en/how-long-is-a-nautical-mile/"><b>nautical mile</b></a> is
        <b>one minute of arc</b> of a meridian. That means 60 nautical miles make one degree of
        latitude, so a navigator can read distances straight off the chart without converting
        anything. Since 1929 it has been <b>exactly 1,852 metres</b>: 15% longer than the statute
        mile. A knot is simply one nautical mile per hour.
      </p>

      <h2>So how much is that in real things?</h2>
      <p>
        Units make more sense laid over something you know. Here are this article's distances turned
        into things: <a href="/en/how-long-is-a-marathon/">a marathon</a> is 26 miles and 385 yards,
        or 42.195 km in the system that did not invent it;
        <a href="/en/how-far-is-10000-steps/">10,000 steps</a> is about 4.7 miles; and
        <a href="/en/how-far-away-is-the-horizon/">the horizon</a>, seen from the beach, is
        2.9 miles away — 2.5 nautical miles, the distance at which a ship disappears.
      </p>

      <h2>Frequently asked questions about distance units</h2>
      <dl class="faq">
        <dt>What are the units of distance?</dt>
        <dd>In the metric system, the <b>metre</b> and its multiples (kilometre, centimetre,
          millimetre). In the imperial system, the <a href="${conv}?d=1&u=mi">mile</a> (1,609.344 m),
          the <a href="${conv}?d=1&u=yd">yard</a> (0.9144 m), the
          <a href="${conv}?d=1&u=ft">foot</a> (0.3048 m) and the
          <a href="${conv}?d=1&u=in">inch</a> (2.54 cm). At sea and in the air there is the
          <a href="/en/how-long-is-a-nautical-mile/">nautical mile</a> (1,852 m), and in astronomy
          the light year.</dd>

        <dt>Why is a mile 5,280 feet?</dt>
        <dd>Because an English statute of 1593 set it at eight furlongs of forty rods of sixteen and
          a half feet: 5,280 feet. Parliament chose to stretch the mile (the Roman one was 5,000
          feet) rather than shorten the rod, because every deed and every land tax was measured in
          rods and furlongs. Its exact metric value, 1,609.344 m, dates from 1959.</dd>

        <dt>Where does the metre come from?</dt>
        <dd>From the Earth. In 1791 the French Academy of Sciences defined it as one ten-millionth
          of the quadrant of the meridian through Paris, and Delambre and Méchain took seven years
          (1792-1798) to measure the arc between Dunkirk and Barcelona. They got it slightly wrong:
          the real quadrant is about 10,001,966 metres, so the metre came out roughly 0.2 mm short,
          and that error is still inside the unit.</dd>

        <dt>Are imperial units really defined in metres?</dt>
        <dd>Yes. Since the International Yard and Pound Agreement of 1959, a yard is
          <i>exactly</i> 0.9144 metres, and the foot (0.3048 m), the inch (2.54 cm) and the mile
          (1,609.344 m) all follow from it. The United States kept a slightly different survey foot
          until it was retired on 1 January 2023.</dd>

        <dt>How long is a league?</dt>
        <dd>It was never one fixed length: it meant roughly an hour's walk. The Castilian league was
          <a href="${conv}?d=5.5727&u=km">5,572.7 metres</a> (20,000 Castilian feet) and the old
          English land league was three miles, about 4,828 metres.</dd>

        <dt>What is the difference between a mile and a nautical mile?</dt>
        <dd>A statute mile is 1,609.344 metres and a nautical mile is exactly 1,852 metres, 15%
          longer. The statute mile comes from Roman paces and English farmland; the nautical mile
          comes from the planet, being one minute of arc of a meridian.</dd>
      </dl>
      <p>
        Just want the number? Use the <a href="${conv}">distance converter</a>. Want to see it?
        Type a distance into the <a href="/en/distances/">distances tool</a> and it is drawn to
        scale over your city, or <a href="/en/measure-distance/">measure a distance</a> point by
        point on the map. And if areas are more your thing, there is the
        <a href="/en/">Hectareometer</a> and the
        <a href="/en/hectares-to-square-meters/">area converter</a>.
      </p>`;
  return {
    section: 'distancias', lang: 'en', key: 'unidades-distancia', ha: 0,
    family: 'distancias', published: '2026-08-25', modified: '2026-09-24',
    slug: 'distance-units',
    path: DISTANCE_UNITS_ALTERNATES.en, alternates: DISTANCE_UNITS_ALTERNATES,
    dist: 1, distUnit: 'mi',
    presetExtra: ' var PRESET_ZOOM = 13; var PRESET_LAT = 51.5074; var PRESET_LON = -0.1278;',
    title: 'Distance units: metre, mile, foot, league and where they came from | Hectareometer',
    description: 'A kilometre is a thousand metres and a mile is 1,609.344: one of those numbers was chosen and the other was not. The table of every distance unit, the 0.2 mm error still inside the metre, and why a mile is 5,280 feet.',
    h1: 'From the foot to the metre: why we measure distance the way we do',
    intro,
    question: 'What are the units of distance?',
    answer: 'In the metric system, the metre and its multiples (kilometre, centimetre, millimetre). In the imperial system, the mile (1,609.344 m), the yard (0.9144 m), the foot (0.3048 m) and the inch (2.54 cm). At sea and in the air there is the nautical mile (1,852 m), and in astronomy the light year.',
    faqs: [
      { q: 'What are the units of distance?', a: 'In the metric system, the metre and its multiples (kilometre, centimetre, millimetre). In the imperial system, the mile (1,609.344 m), the yard (0.9144 m), the foot (0.3048 m) and the inch (2.54 cm). At sea and in the air there is the nautical mile (1,852 m), and in astronomy the light year.' },
      { q: 'Why is a mile 5,280 feet?', a: 'Because an English statute of 1593 set it at eight furlongs of forty rods of sixteen and a half feet: 5,280 feet. Parliament chose to stretch the mile (the Roman one was 5,000 feet) rather than shorten the rod, because every deed and every land tax was measured in rods and furlongs. Its exact metric value, 1,609.344 m, dates from 1959.' },
      { q: 'Where does the metre come from?', a: 'From the Earth. In 1791 the French Academy of Sciences defined it as one ten-millionth of the quadrant of the meridian through Paris, and Delambre and Méchain took seven years (1792-1798) to measure the arc between Dunkirk and Barcelona. They got it slightly wrong: the real quadrant is about 10,001,966 metres, so the metre came out roughly 0.2 mm short, and that error is still inside the unit.' },
      { q: 'Are imperial units really defined in metres?', a: 'Yes. Since the International Yard and Pound Agreement of 1959, a yard is exactly 0.9144 metres, and the foot (0.3048 m), the inch (2.54 cm) and the mile (1,609.344 m) all follow from it. The United States kept a slightly different survey foot until it was retired on 1 January 2023.' },
      { q: 'How long is a league?', a: "It was never one fixed length: it meant roughly an hour's walk. The Castilian league was 5,572.7 metres (20,000 Castilian feet) and the old English land league was three miles, about 4,828 metres." },
      { q: 'What is the difference between a mile and a nautical mile?', a: 'A statute mile is 1,609.344 metres and a nautical mile is exactly 1,852 metres, 15% longer. The statute mile comes from Roman paces and English farmland; the nautical mile comes from the planet, being one minute of arc of a meridian.' },
    ],
    linkLabel: 'Distance units',
  };
}

// ---- SPOKE · ¿Qué es una milla? -------------------------------------------
//
// Primer spoke del hub /unidades-de-distancia/ (serie «El origen de las
// unidades», bloque B). Reparto de intención: la consulta «millas a km» la
// sirve el conversor /kilometros-a-millas/; este artículo sirve «qué es una
// milla», «por qué mide 1.609 metros» y «cuántas millas hay».
//
// Datos validados 2026-09-04 (web):
// - Milla romana: mille passus, mil pasos dobles = 5.000 pies romanos ≈
//   1.479 m. Milla estatutaria: 5.280 pies = 1.760 yardas = 8 furlongs, y el
//   estatuto de 1593 (35 Eliz. I c. 6) la fijó así — «eight Furlongs, every
//   Furlong forty Poles, and every Pole sixteen Foot and an half» — para no
//   tener que acortar la percha, lo que habría equivalido a subir los
//   impuestos de las tierras ya medidas. Valor exacto (1.609,344 m) desde el
//   International Yard and Pound Agreement de 1959.
//   Milla escocesa 1.976 yardas ≈ 1.807 m; milla irlandesa 2.240 yardas =
//   2.048,256 m; «mil» escandinava = 10 km desde la metrificación del XIX;
//   US survey mile 1.609,347 m, retirada el 1 de enero de 2023.
//   https://en.wikipedia.org/wiki/Mile
// - Milla escocesa: abolida tres veces (acta del Parlamento escocés de 1685,
//   Tratado de Unión de 1707 y Weights and Measures Act de 1824); la Royal
//   Mile de Edimburgo mide aproximadamente una milla escocesa.
//   https://en.wikipedia.org/wiki/Scottish_mile
// - Milla castellana: mil pasos geométricos de cinco pies castellanos =
//   1.393,18 m; la legua común (5.572,7 m) son cuatro de esas millas.
//   https://es.wikipedia.org/wiki/Anexo:Antiguas_medidas_espa%C3%B1olas
// - Récord del mundo de la milla: Josh Kerr 3:42,66 el 18 de julio de 2026 en
//   Londres, rompiendo los 3:43,13 de Hicham El Guerrouj (1999) tras 27 años.
//   Roger Bannister bajó de cuatro minutos el 6 de mayo de 1954 (3:59,4,
//   Oxford). Récord femenino: Faith Kipyegon, 4:07,64 (Mónaco, 2023).
//   https://worldathletics.org/news/report/london-athletics-meet-2026-josh-kerr-world-mile-record
//   https://en.wikipedia.org/wiki/Mile_run_world_record_progression
// - Kipyegon corrió 4:06,42 en el Breaking4 de Nike (París, 26 de junio de
//   2025), la milla más rápida jamás corrida por una mujer, pero no es
//   récord: llevaba liebres masculinas y zapatillas no homologadas.
//   https://en.wikipedia.org/wiki/Breaking4
// - Desde 1976, cuando la federación internacional adoptó el sistema métrico
//   como norma, la milla es la única distancia no métrica con récord del mundo
//   oficial. https://en.wikipedia.org/wiki/Mile_run_world_record_progression
const MILE_ALTERNATES = {
  es: '/que-es-una-milla/',
  en: '/en/what-is-a-mile/',
};

function mileArticle(lang) {
  const es = lang === 'es';
  if (es) {
  const conv = '/kilometros-a-millas/';
  const hub = '/unidades-de-distancia/';
  const dist = (d, u, z) => `/distancias/?d=${d}&u=${u}&lat=39.4699&lon=-0.3763&z=${z}`;
  const intro = `      <p>
        <b>Una milla son 1.609,344 metros exactos</b>: <b><a href="${dist(1, 'mi', 13)}">1,609
        kilómetros</a></b>, o lo que es lo mismo, 5.280 pies, 1.760 yardas y ocho furlongs. El mapa
        de arriba dibuja ese radio de una milla sobre Valencia; arrástralo hasta tu ciudad para
        verla a escala. Si solo quieres el número, el
        <a href="${conv}?d=1&u=mi">conversor de distancias</a> lo hace al instante.
      </p>
      <p>
        Lo interesante de la milla no es cuánto mide, sino <b>por qué mide justo eso</b>. Un
        kilómetro son mil metros porque alguien lo decidió en un despacho de París; una milla son
        1.609,344 metros porque un legionario romano iba contando pasos, porque una yunta de bueyes
        se cansaba cada 201 metros y porque en 1593 al Parlamento inglés le salía más barato
        estirar la milla que volver a medir el país. Este artículo forma parte de
        <a href="${hub}">las unidades de distancia y de dónde vienen</a>.
      </p>

      <h2>La milla es romana: mil pasos de un legionario</h2>
      <p>
        La palabra lo dice todo. <i>Milla</i> viene de <b><i>mille passus</i></b>, «mil pasos», y el
        paso romano no era una zancada sino un <b>paso doble</b>: se contaba cada vez que volvía a
        pisar el mismo pie. Mil de esos pasos son <b>5.000 pies romanos</b>, unos
        <b><a href="${dist(1479, 'm', 13)}">1.479 metros</a></b>, según las estimaciones modernas.
      </p>
      <p>
        No era una medida teórica: era la unidad con la que el ejército romano administraba un
        imperio. Cada milla de calzada llevaba clavado un <b>miliario</b>, una columna de piedra con
        la distancia y el nombre del emperador que había pagado la obra, y en Hispania todavía se
        conservan muchos. La milla de hoy y aquella se llevan <b>130 metros</b>: la nuestra es un
        9 % más larga. Ese 9 % lo puso Inglaterra, y tiene una explicación muy concreta.
      </p>

      <h2>Por qué una milla mide 5.280 pies y no 5.000</h2>
      <p>
        Entre los romanos y nosotros se cuela el campo inglés. Los labradores no medían en millas,
        medían en <b>furlongs</b> (<i>furrow long</i>, «surco de largo»): la distancia que araba una
        yunta de bueyes antes de parar a descansar, <b>660 pies</b>, unos
        <a href="${conv}?d=201,168&u=m">201 metros</a>. El furlong se dividía en <b>perchas</b> de
        <b>16 pies y medio</b>, y en perchas estaban medidas las fincas, las escrituras y los
        impuestos de toda Inglaterra desde Enrique VIII.
      </p>
      <p>
        El problema es que una milla romana de 5.000 pies no cabe en un número redondo de furlongs:
        salen 7,57. En <b>1593</b>, un estatuto de Isabel I (35 Eliz. I c. 6) resolvió el desajuste
        de la única manera que no costaba dinero: en vez de acortar la percha una onceava parte
        —lo que habría hecho que cada finca del país «midiera» más y pagara más impuestos—,
        <b>estiró la milla</b> hasta que encajaran ocho furlongs enteros:
      </p>
      <p style="text-align:center">
        <b>8 furlongs × 40 perchas × 16,5 pies = 5.280 pies</b>
      </p>
      <p>
        Por eso la milla mide 1.609 metros y no 1.480: para no tener que recatastrar Inglaterra. El
        número redondo de la historia no es el 5.280 sino el 8, y está en furlongs, no en pies —una
        unidad que, por cierto, <a href="/de-donde-viene-el-pie/">tampoco mide lo que mide ningún
        pie</a>. Y
        ese valor tan preciso que usamos hoy, <b>1.609,344 metros</b>, es mucho más moderno: sale
        del <b>acuerdo internacional de la yarda y la libra de 1959</b>, que definió la yarda como
        0,9144 metros exactos. Desde entonces <b>la milla se define en metros</b>: es una unidad
        imperial medida con el sistema métrico, y el metro, a su vez,
        <a href="/origen-del-metro/">salió de medir el meridiano terrestre</a> a pie durante siete
        años. Son las dos formas opuestas de fabricar una unidad.
      </p>

      <h2>No hay una milla, hay muchas</h2>
      <p>
        «Milla» ha sido durante siglos el nombre genérico de «una distancia larga a pie», y cada
        sitio la ajustó a lo suyo. Estas son las principales:
      </p>
      <table class="equiv-table">
        <thead><tr><th>Milla</th><th>Cuánto mide</th><th>Dónde y cuándo</th></tr></thead>
        <tbody>
          <tr><td><a href="${conv}?d=1393&u=m">Milla castellana</a></td><td>1.393 m</td><td>Mil pasos de cinco pies castellanos; cuatro de ellas hacen una legua</td></tr>
          <tr><td><a href="${conv}?d=1479&u=m">Milla romana</a></td><td>≈ 1.479 m</td><td><i>Mille passus</i>: 5.000 pies romanos</td></tr>
          <tr><td><a href="${conv}?d=1&u=mi">Milla terrestre o estatutaria</a></td><td>1.609,344 m</td><td>La de hoy: Reino Unido, Estados Unidos y poco más</td></tr>
          <tr><td>US survey mile</td><td>1.609,347 m</td><td>La del catastro estadounidense, retirada el 1 de enero de 2023</td></tr>
          <tr><td><a href="${conv}?d=1807&u=m">Milla escocesa</a></td><td>≈ 1.807 m</td><td>1.976 yardas; abolida tres veces (1685, 1707 y 1824)</td></tr>
          <tr><td><a href="/cuanto-es-una-milla-nautica/">Milla náutica</a></td><td>1.852 m</td><td>Un minuto de arco de meridiano; mar y aire</td></tr>
          <tr><td><a href="${conv}?d=2048&u=m">Milla irlandesa</a></td><td>2.048 m</td><td>2.240 yardas; sobrevivió en los mapas hasta el siglo XX</td></tr>
          <tr><td><a href="${conv}?d=10&u=km">«Mil» escandinava</a></td><td>10.000 m</td><td>Suecia y Noruega, viva hoy: «está a dos <i>mil</i>» son 20 km</td></tr>
        </tbody>
      </table>
      <p>
        Dos de esas filas merecen una nota. La <b>escocesa</b> hubo que abolirla tres veces —por el
        Parlamento escocés en 1685, por el Tratado de Unión de 1707 y por la Weights and Measures
        Act de 1824— y aun así dejó rastro: la <b>Royal Mile</b> de Edimburgo
        se llama así porque mide, más o menos, una milla escocesa, y por eso se hace más larga de lo
        que uno espera. Y la <b>escandinava</b> es la trampa favorita de los viajeros: cuando un
        sueco dice que algo está «a una <i>mil</i>», está diciendo diez kilómetros, no 1,6.
      </p>

      <h2>¿Y en España? La milla que se fue y la que se quedó</h2>
      <p>
        España también tuvo su milla: mil <b>pasos geométricos</b> de cinco pies castellanos,
        <b>1.393 metros</b>. Encajaba limpiamente en el sistema de la época, porque
        <a href="/cuanto-es-una-legua/">la legua común</a> (5.572,7 m) son exactamente cuatro
        millas castellanas. Desapareció con el sistema métrico, adoptado por la Ley de Pesas y
        Medidas de 1849.
      </p>
      <p>
        Lo que no desapareció es la milla en el mar y en el aire, que es <b>otra unidad distinta</b>
        y la única «milla» oficial que se usa hoy en España: la
        <a href="/cuanto-es-una-milla-nautica/">milla náutica</a>, 1.852 metros exactos, un 15 % más
        larga que la terrestre. Cuando el parte marítimo habla de millas o un avión da su distancia
        al aeropuerto, son estas.
      </p>

      <h2>Cuánto es una milla en cosas que conoces</h2>
      <ul>
        <li><b>Andando</b>: unos veinte minutos a paso normal (5 km/h). Los famosos
          <a href="/cuanto-son-10000-pasos/">10.000 pasos</a> son 4,7 millas.</li>
        <li><b>En coche</b>: el límite de 70 mph de las autopistas británicas y de buena parte de
          Estados Unidos son 112 km/h; las 30 mph de ciudad, 48 km/h.</li>
        <li><b>Corriendo</b>: <a href="/cuanto-mide-un-maraton/">un maratón</a> son 26 millas y 385
          yardas, y una carrera popular de 5 km son 3,1 millas.</li>
        <li><b>En el horizonte</b>: desde la orilla de la playa,
          <a href="/a-que-distancia-esta-el-horizonte/">el mar se acaba</a> a 4,7 km, es decir, a
          menos de tres millas.</li>
        <li><b>Las 500 millas de Indianápolis</b>: 200 vueltas a un óvalo de 2,5 millas, en total
          <a href="${dist("804,672", 'km', 6)}">804,672 km</a>.</li>
      </ul>

      <h2>La milla del atletismo: la unidad imperial que no se rinde</h2>
      <p>
        En <b>1976</b>, la federación internacional adoptó el sistema métrico como norma y dejó de
        homologar récords en distancias imperiales, con una excepción: <b>la milla</b>. Sigue siendo
        hoy la <b>única distancia no métrica con récord del mundo oficial</b>, y lo es por una razón
        sentimental —la <b>barrera de los cuatro minutos</b>—.
        <b>Roger Bannister</b> la rompió el <b>6 de mayo de 1954</b> en Oxford con 3:59,4, en una
        pista de ceniza y con dos liebres.
      </p>
      <p>
        Setenta y dos años después, el récord aguanta bastante mejor que la unidad: el <b>18 de
        julio de 2026</b>, en Londres, el británico <b>Josh Kerr</b> corrió la milla en
        <b>3:42,66</b> y se convirtió en el primer hombre en bajar de 3:43, borrando los 3:43,13 que
        Hicham El Guerrouj había firmado en 1999 y que llevaban <b>27 años</b> en pie. Son 26 km/h
        de media sostenidos durante casi cuatro minutos. En mujeres, el récord es de <b>Faith
        Kipyegon</b>: 4:07,64 en Mónaco (2023). La keniana corrió 4:06,42 en el Breaking4 de París
        el 26 de junio de 2025 —la milla más rápida jamás corrida por una mujer—, pero no cuenta
        como récord: llevaba liebres masculinas y zapatillas sin homologar.
      </p>

      <h2>Tabla de conversión rápida</h2>
      <table class="equiv-table">
        <thead><tr><th>Millas</th><th>Kilómetros</th><th>Qué es</th></tr></thead>
        <tbody>
          <tr><td><a href="${conv}?d=1&u=mi">1 milla</a></td><td>1,609 km</td><td>Veinte minutos andando</td></tr>
          <tr><td><a href="${conv}?d=3,1&u=mi">3,1 millas</a></td><td>5 km</td><td>La carrera popular de toda la vida</td></tr>
          <tr><td><a href="${conv}?d=6,2&u=mi">6,2 millas</a></td><td>10 km</td><td>Un diez mil</td></tr>
          <tr><td><a href="${conv}?d=13,1&u=mi">13,1 millas</a></td><td>21,1 km</td><td>Media maratón</td></tr>
          <tr><td><a href="${conv}?d=26,219&u=mi">26,219 millas</a></td><td>42,195 km</td><td><a href="/cuanto-mide-un-maraton/">Maratón</a> (26 millas y 385 yardas)</td></tr>
          <tr><td><a href="${conv}?d=100&u=mi">100 millas</a></td><td>160,9 km</td><td>Una ultramaratón clásica</td></tr>
        </tbody>
      </table>
      <p>
        Al revés, para hacerlo de cabeza: <b>un kilómetro son 0,62 millas</b>, algo menos de dos
        tercios. Y ojo con la regla rápida de los corredores: multiplicar las millas por 1,6 se
        queda corto en 9 metros por milla, que en un maratón son casi 250 metros.
      </p>

      <h2>Preguntas frecuentes sobre la milla</h2>
      <dl class="faq">
        <dt>¿Cuántos kilómetros son una milla?</dt>
        <dd>Una milla terrestre son <a href="${conv}?d=1&u=mi">1,609344 kilómetros</a>, es decir
          1.609,344 metros. A la inversa, un kilómetro son 0,621 millas.</dd>

        <dt>¿Por qué una milla mide 1.609 metros?</dt>
        <dd>Porque un estatuto inglés de 1593 la fijó en ocho furlongs de cuarenta perchas de
          dieciséis pies y medio: 5.280 pies. El Parlamento prefirió estirar la milla (la romana
          eran 5.000 pies) antes que acortar la percha, porque todas las escrituras y todos los
          impuestos sobre la tierra estaban medidos en perchas y furlongs. Su valor exacto en
          metros, 1.609,344, es del acuerdo internacional de 1959.</dd>

        <dt>¿De dónde viene la palabra milla?</dt>
        <dd>Del latín mille passus, «mil pasos». El paso romano era doble —se contaba cada vez que
          volvía a pisar el mismo pie—, así que mil pasos eran 5.000 pies romanos, unos 1.479
          metros. Cada milla de calzada romana estaba marcada con un miliario de piedra.</dd>

        <dt>¿Cuántos pies y cuántas yardas tiene una milla?</dt>
        <dd>5.280 pies, 1.760 yardas y 8 furlongs. Los tres números vienen del mismo estatuto de
          1593: el que es redondo es el 8, porque la milla se ajustó al furlong y no al revés.</dd>

        <dt>¿Qué diferencia hay entre una milla y una milla náutica?</dt>
        <dd>La milla terrestre mide 1.609,344 metros y viene de los pasos romanos y del campo
          inglés. La milla náutica mide 1.852 metros exactos y viene del planeta: es un minuto de
          arco de meridiano. La náutica es un 15 % más larga.</dd>

        <dt>¿Se usa la milla en España?</dt>
        <dd>En tierra no: España adoptó el sistema métrico en 1849 y la antigua milla castellana de
          1.393 metros desapareció con él. En el mar y en el aire sí se usa, pero es la milla
          náutica de 1.852 metros, que es otra unidad.</dd>

        <dt>¿Cuánto se tarda en andar una milla?</dt>
        <dd>Unos veinte minutos a paso normal (5 km/h) y unos quince a paso ligero. Corriendo, un
          aficionado la hace en ocho o nueve minutos; el récord del mundo está en 3:42,66.</dd>
      </dl>
      <p>
        ¿Quieres el número y ya? Usa el <a href="${conv}">conversor de kilómetros a millas</a>.
        ¿Quieres verlo? Escribe una distancia en la
        <a href="/distancias/">herramienta de distancias</a> y se dibuja a escala sobre tu ciudad, o
        <a href="/medir-distancias/">mide una distancia</a> punto a punto en el mapa. Y si quieres
        la historia completa —el metro, el pie, la legua y por qué no nos ponemos de acuerdo—, está
        en <a href="${hub}">las unidades de distancia</a>.
      </p>`;
  return {
    section: 'distancias', lang: 'es', key: 'que-es-una-milla', ha: 0,
    family: 'distancias', published: '2026-09-04', modified: '2026-10-04',
    slug: 'que-es-una-milla',
    path: MILE_ALTERNATES.es, alternates: MILE_ALTERNATES,
    dist: 1, distUnit: 'mi',
    presetExtra: ' var PRESET_ZOOM = 13; var PRESET_LAT = 39.4699; var PRESET_LON = -0.3763;',
    title: '¿Qué es una milla? Por qué mide 1.609 metros y no otra cosa | Hectareómetro',
    description: 'Una milla son 1.609,344 metros: 5.280 pies, 1.760 yardas y ocho furlongs. De los mil pasos del legionario romano al estatuto de 1593 que la estiró para no subir los impuestos. Con tabla de conversión y dibujada a escala en el mapa.',
    h1: '¿Qué es una milla?',
    intro,
    question: '¿Cuánto es una milla?',
    answer: 'Una milla terrestre son 1.609,344 metros exactos: 1,609 kilómetros, 5.280 pies, 1.760 yardas u ocho furlongs. Viene de la milla romana de mil pasos dobles (unos 1.479 m) y la fijó en su longitud actual un estatuto inglés de 1593.',
    faqs: [
      { q: '¿Cuántos kilómetros son una milla?', a: 'Una milla terrestre son 1,609344 kilómetros, es decir 1.609,344 metros. A la inversa, un kilómetro son 0,621 millas.' },
      { q: '¿Por qué una milla mide 1.609 metros?', a: 'Porque un estatuto inglés de 1593 la fijó en ocho furlongs de cuarenta perchas de dieciséis pies y medio: 5.280 pies. El Parlamento prefirió estirar la milla (la romana eran 5.000 pies) antes que acortar la percha, porque todas las escrituras y todos los impuestos sobre la tierra estaban medidos en perchas y furlongs. Su valor exacto en metros, 1.609,344, es del acuerdo internacional de 1959.' },
      { q: '¿De dónde viene la palabra milla?', a: 'Del latín mille passus, «mil pasos». El paso romano era doble —se contaba cada vez que volvía a pisar el mismo pie—, así que mil pasos eran 5.000 pies romanos, unos 1.479 metros. Cada milla de calzada romana estaba marcada con un miliario de piedra.' },
      { q: '¿Cuántos pies y cuántas yardas tiene una milla?', a: '5.280 pies, 1.760 yardas y 8 furlongs. Los tres números vienen del mismo estatuto de 1593: el que es redondo es el 8, porque la milla se ajustó al furlong y no al revés.' },
      { q: '¿Qué diferencia hay entre una milla y una milla náutica?', a: 'La milla terrestre mide 1.609,344 metros y viene de los pasos romanos y del campo inglés. La milla náutica mide 1.852 metros exactos y viene del planeta: es un minuto de arco de meridiano. La náutica es un 15 % más larga.' },
      { q: '¿Se usa la milla en España?', a: 'En tierra no: España adoptó el sistema métrico en 1849 y la antigua milla castellana de 1.393 metros desapareció con él. En el mar y en el aire sí se usa, pero es la milla náutica de 1.852 metros, que es otra unidad.' },
      { q: '¿Cuánto se tarda en andar una milla?', a: 'Unos veinte minutos a paso normal (5 km/h) y unos quince a paso ligero. Corriendo, un aficionado la hace en ocho o nueve minutos; el récord del mundo está en 3:42,66.' },
    ],
    linkLabel: '¿Qué es una milla?',
  };
  }

  // English mirror (universal topic). Preset: a one-mile radius over Times
  // Square, and the copy leads with feet/yards because that is how the reader
  // of the English page thinks about it.
  const conv = '/en/kilometers-to-miles/';
  const hub = '/en/distance-units/';
  const dist = (d, u, z) => `/en/distances/?d=${d}&u=${u}&lat=40.7580&lon=-73.9855&z=${z}`;
  const intro = `      <p>
        <b>A mile is 5,280 feet</b>: 1,760 yards, eight furlongs, and — since 1959 —
        <b><a href="${dist(1, 'mi', 13)}">exactly 1,609.344 metres</a></b>. The map above draws that
        one-mile radius over Times Square; drag it to your own town to see it to scale. If all you
        want is the number, the <a href="${conv}?d=1&u=mi">distance converter</a> does it instantly.
      </p>
      <p>
        The interesting thing about the mile is not how long it is, but <b>why it is that long</b>.
        A kilometre is a thousand metres because somebody decided so in a Paris office; a mile is
        5,280 feet because a Roman legionary counted paces, because an ox team stopped to rest every
        660 feet, and because in 1593 Parliament worked out that stretching the mile was cheaper
        than re-measuring England. This article is part of
        <a href="${hub}">the distance units and where they came from</a>.
      </p>

      <h2>The mile is Roman: a thousand paces of a legionary</h2>
      <p>
        The name says it. <i>Mile</i> comes from <b><i>mille passus</i></b>, “a thousand paces”, and
        the Roman pace was not a single step but a <b>double step</b> — counted every time the same
        foot hit the ground again. A thousand of those are <b>5,000 Roman feet</b>, about
        <b><a href="${dist(1479, 'm', 13)}">1,479 metres</a></b> by modern estimates.
      </p>
      <p>
        It was not a theory: it was how Rome administered an empire. Every mile of road carried a
        <b>milestone</b> giving the distance and the name of the emperor who had paid for the
        paving, and hundreds still stand around the Mediterranean. Today's mile is <b>130 metres</b>
        longer than that one — 9% longer. England added that 9%, and it had a very specific reason.
      </p>

      <h2>Why is a mile 5,280 feet and not 5,000?</h2>
      <p>
        Between the Romans and us sits the English field. Farmers did not measure in miles, they
        measured in <b>furlongs</b> (<i>furrow long</i>): the distance an ox team ploughed before
        stopping to rest, <b>660 feet</b>, about <a href="${conv}?d=201.168&u=m">201 metres</a>. A
        furlong was forty <b>rods</b> of <b>sixteen and a half feet</b>, and every field, every deed
        and every land tax in England had been measured in rods since Henry VIII.
      </p>
      <p>
        The trouble is that a Roman mile of 5,000 feet is not a round number of furlongs: it is
        7.57. In <b>1593</b> a statute of Elizabeth I (35 Eliz. I c. 6) fixed the mismatch the only
        way that cost nothing: instead of shortening the rod by one eleventh — which would have made
        every holding in the country “measure” more and pay more tax — it <b>stretched the mile</b>
        until eight whole furlongs fitted:
      </p>
      <p style="text-align:center">
        <b>8 furlongs × 40 rods × 16.5 feet = 5,280 feet</b>
      </p>
      <p>
        So the mile is 5,280 feet in order to avoid re-surveying England. The round number in the
        story is not 5,280 but 8, and it is counted in furlongs, not feet — a unit which, as it
        happens, <a href="/en/where-the-foot-comes-from/">does not match anybody's foot either</a>. The precise figure we use
        today, <b>1,609.344 metres</b>, is far more recent: it comes from the <b>International Yard
        and Pound Agreement of 1959</b>, which defined the yard as exactly 0.9144 metres. Ever since
        then, <b>the mile is defined in metres</b> — an imperial unit measured by the metric system.
        And the metre, in turn, <a href="/en/origin-of-the-metre/">came out of measuring the Earth's
        meridian</a> on foot over seven years. They are the two opposite ways of building a unit.
      </p>

      <h2>There is no such thing as “the” mile</h2>
      <p>
        For centuries “mile” was just the generic word for “a long walk”, and every country tuned it
        to its own. These are the main ones:
      </p>
      <table class="equiv-table">
        <thead><tr><th>Mile</th><th>How long</th><th>Where and when</th></tr></thead>
        <tbody>
          <tr><td><a href="${conv}?d=1393&u=m">Castilian mile</a></td><td>1,393 m</td><td>A thousand paces of five Castilian feet; four of them made a league</td></tr>
          <tr><td><a href="${conv}?d=1479&u=m">Roman mile</a></td><td>≈ 1,479 m</td><td><i>Mille passus</i>: 5,000 Roman feet</td></tr>
          <tr><td><a href="${conv}?d=1&u=mi">Statute mile</a></td><td>1,609.344 m</td><td>Today's mile: the UK, the US and little else</td></tr>
          <tr><td>US survey mile</td><td>1,609.347 m</td><td>The surveyor's mile, retired on 1 January 2023</td></tr>
          <tr><td><a href="${conv}?d=1807&u=m">Scots mile</a></td><td>≈ 1,807 m</td><td>1,976 yards; abolished three times (1685, 1707 and 1824)</td></tr>
          <tr><td><a href="/en/how-long-is-a-nautical-mile/">Nautical mile</a></td><td>1,852 m</td><td>One minute of arc of a meridian; sea and air</td></tr>
          <tr><td><a href="${conv}?d=2048&u=m">Irish mile</a></td><td>2,048 m</td><td>2,240 yards; still on maps into the 20th century</td></tr>
          <tr><td><a href="${conv}?d=10&u=km">Scandinavian <i>mil</i></a></td><td>10,000 m</td><td>Sweden and Norway, alive today: “two <i>mil</i> away” means 20 km</td></tr>
        </tbody>
      </table>
      <p>
        Two of those rows deserve a footnote. The <b>Scots mile</b> had to be abolished three times —
        by the Scottish Parliament in 1685, by the Treaty of Union in 1707 and by the Weights and
        Measures Act of 1824 — and it still left a mark:
        Edinburgh's <b>Royal Mile</b> is called that because it is roughly one Scots mile long,
        which is why it feels longer than it should. And the Scandinavian <b>mil</b> is the classic
        traveller's trap: when a Swede says something is “a mil away”, that is ten kilometres, not
        1.6.
      </p>

      <h2>Miles, metres and the countries that kept them</h2>
      <p>
        The mile survives on road signs in the <b>United Kingdom</b>, the <b>United States</b> and a
        handful of territories, and almost nowhere else. Britain is the strangest case: it buys
        petrol in litres and food in kilograms, but still drives in miles and drinks beer in pints.
        The United States is stranger still — its mile has been legally defined in metres since the
        nineteenth century, so the country is quietly metric and does not know it.
      </p>
      <p>
        Rough conversions worth memorising: <b>a kilometre is 0.62 miles</b>, a bit under two
        thirds. And beware the runners' shortcut: multiplying miles by 1.6 falls 9 metres short per
        mile, which is almost 250 metres over
        <a href="/en/how-long-is-a-marathon/">a marathon</a>.
      </p>

      <h2>What a mile looks like in things you know</h2>
      <ul>
        <li><b>On foot</b>: about twenty minutes at a normal walking pace (3 mph).
          <a href="/en/how-far-is-10000-steps/">Ten thousand steps</a> come to 4.7 miles.</li>
        <li><b>Driving</b>: 70 mph, the British motorway and much of the US interstate limit, is
          113 km/h; 30 mph in town is 48 km/h.</li>
        <li><b>Running</b>: <a href="/en/how-long-is-a-marathon/">a marathon</a> is 26 miles and 385
          yards, and a 5K is 3.1 miles.</li>
        <li><b>At the beach</b>: <a href="/en/how-far-away-is-the-horizon/">the horizon</a> is under
          three miles away (4.7 km).</li>
        <li><b>The Indy 500</b>: 200 laps of a 2.5-mile oval, or
          <a href="${dist(804.672, 'km', 6)}">804.672 km</a> in total.</li>
      </ul>

      <h2>The mile in athletics: the imperial unit that refuses to die</h2>
      <p>
        In <b>1976</b> World Athletics made the metric system its standard and stopped ratifying
        records at imperial distances, with one exception: <b>the mile</b>. It is still the
        <b>only non-metric distance with an official world record</b>, and the reason is sentimental
        — the <b>four-minute barrier</b>. <b>Roger Bannister</b> broke it on <b>6 May
        1954</b> at Iffley Road in Oxford, running 3:59.4 on a cinder track behind two pacemakers.
      </p>
      <p>
        Seventy-two years on, the record is aging better than the unit. On <b>18 July 2026</b> in
        London, Britain's <b>Josh Kerr</b> ran <b>3:42.66</b> and became the first man under 3:43,
        erasing the 3:43.13 Hicham El Guerrouj had set in 1999 — a mark that had stood for <b>27
        years</b>. That is an average of 16 mph held for nearly four minutes. The women's record is
        <b>Faith Kipyegon</b>'s 4:07.64, set in Monaco in 2023; her 4:06.42 at Nike's Breaking4 in
        Paris on 26 June 2025 is the fastest mile ever run by a woman but does not count, because
        she used male pacemakers and unapproved shoes.
      </p>

      <h2>Quick conversion table</h2>
      <table class="equiv-table">
        <thead><tr><th>Miles</th><th>Kilometres</th><th>What it is</th></tr></thead>
        <tbody>
          <tr><td><a href="${conv}?d=1&u=mi">1 mile</a></td><td>1.609 km</td><td>A twenty-minute walk</td></tr>
          <tr><td><a href="${conv}?d=3.1&u=mi">3.1 miles</a></td><td>5 km</td><td>The classic fun run</td></tr>
          <tr><td><a href="${conv}?d=6.2&u=mi">6.2 miles</a></td><td>10 km</td><td>A 10K</td></tr>
          <tr><td><a href="${conv}?d=13.1&u=mi">13.1 miles</a></td><td>21.1 km</td><td>Half marathon</td></tr>
          <tr><td><a href="${conv}?d=26.219&u=mi">26.219 miles</a></td><td>42.195 km</td><td><a href="/en/how-long-is-a-marathon/">Marathon</a> (26 miles 385 yards)</td></tr>
          <tr><td><a href="${conv}?d=100&u=mi">100 miles</a></td><td>160.9 km</td><td>The classic ultra</td></tr>
        </tbody>
      </table>

      <h2>Frequently asked questions about the mile</h2>
      <dl class="faq">
        <dt>How many kilometres is a mile?</dt>
        <dd>A statute mile is <a href="${conv}?d=1&u=mi">1.609344 kilometres</a>, or 1,609.344
          metres. The other way round, a kilometre is 0.621 miles.</dd>

        <dt>Why is a mile 5,280 feet?</dt>
        <dd>Because an English statute of 1593 set it at eight furlongs of forty rods of sixteen and
          a half feet. Parliament chose to stretch the mile (the Roman one was 5,000 feet) rather
          than shorten the rod, because every deed and every land tax was measured in rods and
          furlongs. Its exact metric value, 1,609.344 m, comes from the international agreement of
          1959.</dd>

        <dt>Where does the word mile come from?</dt>
        <dd>From the Latin mille passus, “a thousand paces”. The Roman pace was a double step —
          counted each time the same foot landed again — so a thousand paces were 5,000 Roman feet,
          roughly 1,479 metres. Every mile of Roman road was marked with a stone milestone.</dd>

        <dt>How many feet and yards are in a mile?</dt>
        <dd>5,280 feet, 1,760 yards and 8 furlongs. All three come from the same 1593 statute: the
          round number is the 8, because the mile was fitted to the furlong and not the other way
          round.</dd>

        <dt>What is the difference between a mile and a nautical mile?</dt>
        <dd>The statute mile is 1,609.344 metres and comes from Roman paces and English farmland.
          The nautical mile is exactly 1,852 metres and comes from the planet: it is one minute of
          arc of a meridian. The nautical mile is 15% longer.</dd>

        <dt>Which countries still use miles?</dt>
        <dd>Road signs in miles survive in the United Kingdom, the United States and a handful of
          territories such as the Bahamas, Belize and the Cayman Islands. Everywhere else signs the
          roads in kilometres, and even in the US the mile is legally defined in metres.</dd>

        <dt>How long does it take to walk a mile?</dt>
        <dd>About twenty minutes at a normal pace and fifteen at a brisk one. A recreational runner
          covers it in eight or nine minutes; the world record is 3:42.66.</dd>
      </dl>
      <p>
        Just want the number? Use the <a href="${conv}">kilometers to miles converter</a>. Want to
        see it? Type a distance into the <a href="/en/distances/">distances tool</a> and it is drawn
        to scale over your city, or <a href="/en/measure-distance/">measure a distance</a> point by
        point on the map. And if you want the whole story — the metre, the foot, the league and why
        we still cannot agree — it is in <a href="${hub}">the distance units</a>.
      </p>`;
  return {
    section: 'distancias', lang: 'en', key: 'que-es-una-milla', ha: 0,
    family: 'distancias', published: '2026-09-04', modified: '2026-09-24',
    slug: 'what-is-a-mile',
    path: MILE_ALTERNATES.en, alternates: MILE_ALTERNATES,
    dist: 1, distUnit: 'mi',
    presetExtra: ' var PRESET_ZOOM = 13; var PRESET_LAT = 40.7580; var PRESET_LON = -73.9855;',
    title: 'What is a mile? Why it is 5,280 feet and not 5,000 | Hectareometer',
    description: 'A mile is 5,280 feet: 1,760 yards, eight furlongs and exactly 1,609.344 metres. From the thousand paces of a Roman legionary to the 1593 statute that stretched it to avoid a tax rise. With a conversion table and drawn to scale on the map.',
    h1: 'What is a mile?',
    intro,
    question: 'How long is a mile?',
    answer: 'A statute mile is exactly 1,609.344 metres: 5,280 feet, 1,760 yards or eight furlongs. It descends from the Roman mile of a thousand double paces (about 1,479 m) and was set at its current length by an English statute of 1593.',
    faqs: [
      { q: 'How many kilometres is a mile?', a: 'A statute mile is 1.609344 kilometres, or 1,609.344 metres. The other way round, a kilometre is 0.621 miles.' },
      { q: 'Why is a mile 5,280 feet?', a: 'Because an English statute of 1593 set it at eight furlongs of forty rods of sixteen and a half feet. Parliament chose to stretch the mile (the Roman one was 5,000 feet) rather than shorten the rod, because every deed and every land tax was measured in rods and furlongs. Its exact metric value, 1,609.344 m, comes from the international agreement of 1959.' },
      { q: 'Where does the word mile come from?', a: 'From the Latin mille passus, “a thousand paces”. The Roman pace was a double step — counted each time the same foot landed again — so a thousand paces were 5,000 Roman feet, roughly 1,479 metres. Every mile of Roman road was marked with a stone milestone.' },
      { q: 'How many feet and yards are in a mile?', a: '5,280 feet, 1,760 yards and 8 furlongs. All three come from the same 1593 statute: the round number is the 8, because the mile was fitted to the furlong and not the other way round.' },
      { q: 'What is the difference between a mile and a nautical mile?', a: 'The statute mile is 1,609.344 metres and comes from Roman paces and English farmland. The nautical mile is exactly 1,852 metres and comes from the planet: it is one minute of arc of a meridian. The nautical mile is 15% longer.' },
      { q: 'Which countries still use miles?', a: 'Road signs in miles survive in the United Kingdom, the United States and a handful of territories such as the Bahamas, Belize and the Cayman Islands. Everywhere else signs the roads in kilometres, and even in the US the mile is legally defined in metres.' },
      { q: 'How long does it take to walk a mile?', a: 'About twenty minutes at a normal pace and fifteen at a brisk one. A recreational runner covers it in eight or nine minutes; the world record is 3:42.66.' },
    ],
    linkLabel: 'What is a mile?',
  };
}

// ---- SPOKE · El origen del metro ------------------------------------------
//
// Spoke de la serie «El origen de las unidades» (bloque B, distancias), pareja
// por contraste de /que-es-una-milla/. Artículo bilingüe de DIST_ARTICLES: no
// toca navbar ni footer.
//
// Datos validados 2026-09-17 (web):
// - 1790: Talleyrand propone definir el metro como la longitud del péndulo que
//   bate segundos a 45° de latitud. La Academia lo rechaza porque la gravedad
//   varía con el lugar. Ese péndulo mide ~993,6 mm con g0 = 9,80665 m/s², o sea
//   6,4 mm menos que el metro que salió.
//   https://en.wikipedia.org/wiki/Seconds_pendulum
// - 1791: la Academia de Ciencias francesa define el metro como la
//   diezmillonésima parte del cuadrante del meridiano de París (Polo Norte -
//   ecuador). https://en.wikipedia.org/wiki/History_of_the_metre
// - 1792-1798: Delambre mide el tramo norte (Dunkerque-Rodez, 742,7 km) y
//   Méchain el sur (Rodez-Barcelona, 333,0 km); el arco entero es ~1.076 km,
//   la décima parte del cuadrante. Vuelven a París a finales de noviembre de
//   1798. https://en.wikipedia.org/wiki/Arc_measurement_of_Delambre_and_M%C3%A9chain
// - Méchain: detenido por sospechar que sus instrumentos eran armas e internado
//   en Barcelona al estallar la guerra; sale hacia Italia y vuelve a Francia en
//   1795; dudas sobre sus latitudes de Barcelona (Montjuïc) que nunca publicó;
//   muere de fiebre amarilla el 20 de septiembre de 1804 en Castellón de la
//   Plana, volviendo a medir. https://en.wikipedia.org/wiki/Pierre_M%C3%A9chain
// - 1798-1799: congreso internacional de París. España manda a Gabriel Císcar y
//   a Agustín de Pedrayes (nombramiento del Ministerio de Estado del 12 de
//   septiembre de 1798). El dictamen de 1799 fija el metro en 443,296 líneas de
//   la toesa de París (el provisional de 1793 eran 443,44) y se deposita la
//   barra de platino, el «mètre des Archives».
//   https://es.wikipedia.org/wiki/Gabriel_Ciscar
//   https://asclepio.revistas.csic.es/index.php/asclepio/article/view/826
// - Cuadrante real ≈ 10.001.966 m, así que el metro salió ~0,2 mm corto
//   (0,1966 mm exactamente: 1.966 m repartidos entre 10 millones).
// - 1875: Convención del Metro, firmada en París el 20 de mayo por 17 estados,
//   España entre ellos; crea BIPM, CGPM y CIPM. La revisión del SI de 2019
//   entró en vigor el 20 de mayo de 2019, en su 144º aniversario.
//   https://en.wikipedia.org/wiki/Metre_Convention
// - 1889: prototipo internacional de platino iridiado (90/10) con sección en X.
// - 1960 (11ª CGPM): 1.650.763,73 longitudes de onda del kriptón 86.
// - 1983 (17ª CGPM): 1/299.792.458 de segundo luz, definición vigente.
//   https://en.wikipedia.org/wiki/Metre
// - España: Ley de Pesas y Medidas del 19 de julio de 1849.
// - Francia antes del metro: ~800 nombres de unidades y >250.000 valores
//   distintos; la pinte de París eran 0,93 L y la de Saint-Denis 1,46 L.
//   https://www.nationalgeographic.com/history/history-magazine/article/french-revolution-toppled-king-forged-metric-system
// - A finales de 1793 el Comité de Salvación Pública expulsó de la comisión de
//   pesas y medidas a Delambre, Borda, Laplace, Coulomb, Brisson y Lavoisier;
//   Lavoisier fue guillotinado el 8 de mayo de 1794.
//   https://www.sizes.com/units/meter.htm
const METRE_ALTERNATES = {
  es: '/origen-del-metro/',
  en: '/en/origin-of-the-metre/',
};

function metreArticle(lang) {
  const es = lang === 'es';
  if (es) {
  const conv = '/kilometros-a-millas/';
  const hub = '/unidades-de-distancia/';
  const arc = '/distancias/?d=1075&u=km&lat=41.3874&lon=2.1686&z=4';
  const intro = `      <p>
        <b>El metro nació en 1791 y salió de la Tierra</b>: se definió como la diezmillonésima
        parte de la distancia que va del Polo Norte al ecuador pasando por París. Es decir, que ese
        cuadrante de meridiano mide, por definición, <b>10.000 kilómetros</b>. Nadie lo había
        medido todavía.
      </p>
      <p>
        El círculo del mapa tiene <b><a href="${arc}">1.075 kilómetros de radio</a></b> y su centro
        está en Barcelona: el borde pasa por Dunkerque. Ese es exactamente el trozo de meridiano
        que <b>Jean-Baptiste Delambre y Pierre Méchain</b> salieron a triangular en 1792 para
        averiguar cuánto medía el metro —la décima parte del cuadrante, extrapolada al resto—.
        Tardaron siete años, se equivocaron, y ese error sigue dentro de la unidad hoy. Este
        artículo forma parte de <a href="${hub}">las unidades de distancia y de dónde vienen</a>;
        su hermano por contraste es <a href="/que-es-una-milla/">la milla</a>, que se hizo justo al
        revés.
      </p>

      <h2>Por qué hacía falta inventar el metro</h2>
      <p>
        Antes del metro, en Francia convivían unos <b>800 nombres de unidades</b> y, según los
        historiadores, más de <b>250.000 valores distintos</b>: el mismo nombre medía una cosa en
        cada sitio. La <i>pinte</i> de París eran 0,93 litros y la de Saint-Denis, a diez
        kilómetros, 1,46. El pie de un gremio no era el del gremio de al lado, y la medida de grano
        cambiaba de pueblo a pueblo, casi siempre a favor del señor que la definía. Medir era una
        forma de cobrar.
      </p>
      <p>
        Todas esas unidades tenían un problema común: salían del cuerpo humano o del trabajo
        humano —el pie, el codo, el paso, el surco—, y por tanto <b>no había forma de comprobarlas
        contra nada</b>. La idea revolucionaria, en el sentido literal, fue buscar un patrón que
        estuviera fuera de la discusión: algo que cualquiera, en cualquier país y en cualquier
        siglo, pudiera volver a medir por su cuenta. La historia completa de esas unidades viejas
        está en <a href="${hub}">el pie, la legua y las demás unidades de distancia</a>.
      </p>

      <h2>El metro que estuvo a punto de ser un péndulo</h2>
      <p>
        En <b>1790</b>, Talleyrand propuso a la Asamblea la solución más sencilla: definir la
        unidad como la longitud de un <b>péndulo que bate segundos</b> a 45° de latitud, es decir,
        el que tarda un segundo en cada oscilación. Es un experimento que cabe en una habitación y
        que puede repetir cualquiera con un hilo, un peso y un reloj.
      </p>
      <p>
        La Academia de Ciencias lo rechazó por un motivo incómodo: <b>la gravedad no es la misma en
        todas partes</b>. Cambia con la latitud y con la altitud, así que el péndulo mediría cosas
        ligeramente distintas en París, en Quito o en la cima de una montaña, y la unidad
        dependería de dónde la midieras. Además, definir una longitud a partir de un tiempo
        obligaba a fijar antes el segundo, que venía del calendario del Antiguo Régimen.
      </p>
      <p>
        Lo divertido es lo cerca que estuvo: un péndulo de segundos mide
        <b><a href="${conv}?d=0,9936&u=m">993,6 milímetros</a></b> con la gravedad estándar. Si
        hubiera ganado la propuesta de Talleyrand, el metro sería <b>6,4 milímetros más corto</b> de
        lo que es, y todo lo demás —el kilómetro, el litro, el kilo— estaría corrido en la misma
        proporción.
      </p>

      <h2>1791: medir con el planeta</h2>
      <p>
        La Academia eligió el meridiano. El metro sería la <b>diezmillonésima parte del cuadrante</b>
        del meridiano que pasa por París, del Polo Norte al ecuador. Por qué diez millones y no otra
        cifra es la parte menos épica y más práctica: se sabía de sobra que esa fracción daba una
        longitud parecida a la vara de medir de toda la vida, así que la unidad nueva se parecería
        bastante a lo que la gente ya usaba. El nombre salió del griego <i>métron</i>, «medida».
      </p>
      <p>
        El plan tenía un agujero evidente: nadie podía ir a medir de París al Polo Norte. Lo que sí
        se podía era medir un trozo de meridiano con mucha precisión, calcular cuántos grados
        abarcaba y extrapolar el resto. Se eligió el arco entre <b>Dunkerque y Barcelona</b>: unos
        <b>1.075 kilómetros</b>, la décima parte del cuadrante, casi todo en territorio francés,
        atravesado por el meridiano de París, con los dos extremos al nivel del mar y repartido a
        ambos lados del paralelo 45 para que las deformaciones de la Tierra se compensaran.
      </p>

      <h2>Siete años, una guerra y dos astrónomos</h2>
      <p>
        En <b>junio de 1792</b> salieron de París. <b>Delambre</b> se encargó del tramo norte,
        <b>Dunkerque-Rodez</b>, 742,7 kilómetros; <b>Méchain</b> del sur,
        <b>Rodez-Barcelona</b>, 333 kilómetros. El método era la <b>triangulación</b>: encadenar
        triángulos entre campanarios, torres y cumbres, medir a mano una sola base con reglas de
        platino y deducir por trigonometría todas las demás distancias, sin volver a tocar el suelo.
      </p>
      <p>
        El momento no podía ser peor. Francia estaba en plena Revolución y, poco después, en guerra
        con España. Dos señores subiendo a los campanarios con instrumentos de latón y banderas de
        señales eran, para cualquier vecino, espías. A Delambre lo pararon una y otra vez y tuvo que
        enseñar salvoconductos firmados por autoridades que a veces ya habían sido guillotinadas; a
        finales de 1793 el Comité de Salvación Pública lo <b>expulsó de la propia comisión de pesas
        y medidas</b> junto con Borda, Laplace, Coulomb y Lavoisier, por poco republicanos; a
        Lavoisier, que era el tesorero de la comisión, lo guillotinaron el 8 de mayo de 1794. A
        <b>Méchain lo detuvieron sospechando que sus instrumentos eran armas</b> y,
        cuando estalló la guerra, quedó <b>internado en Barcelona</b>: salió hacia Italia y no pudo
        volver a Francia hasta <b>1795</b>.
      </p>
      <p>
        Volvieron a París <b>a finales de noviembre de 1798</b> con los datos. Siete años para medir
        mil kilómetros.
      </p>

      <h2>El error que Méchain no se atrevió a contar</h2>
      <p>
        Atrapado en Barcelona, Méchain aprovechó para medir la latitud del castillo de
        <b>Montjuïc</b> con todo el cuidado del mundo. Y luego la volvió a medir. Y los dos
        resultados <b>no coincidían</b>: la diferencia era de unos pocos segundos de arco, invisible
        para cualquiera menos para él, pero suficiente para que el dato que iba a definir la unidad
        de longitud del mundo entero no fuera de fiar.
      </p>
      <p>
        No dijo nada. Maquilló los cuadernos, entregó la cifra buena y pasó el resto de su vida
        intentando demostrarse que no se había equivocado. Acabó volviendo a España a prolongar
        el arco hacia el sur, hasta las Baleares, con la idea de que los números nuevos taparan los
        viejos. Murió allí, de <b>fiebre amarilla</b>, el <b>20 de septiembre de 1804, en Castellón
        de la Plana</b>. Delambre heredó los cuadernos, entendió lo que había pasado, publicó los
        datos y guardó el resto en el Observatorio de París, donde aparecieron un siglo y medio
        después.
      </p>
      <p>
        Conviene decirlo claro: el error de Méchain no era fraude de resultados, era un
        <b>problema físico que nadie sabía tratar todavía</b>. La vertical que marca una plomada no
        apunta exactamente al centro de la Tierra cuando tienes una montaña al lado —lo que hoy se
        llama desviación de la vertical—, y Montjuïc, con el mar a un lado y la sierra al otro, es
        un sitio espléndido para que eso pase.
      </p>

      <h2>Los 0,2 milímetros que siguen dentro del metro</h2>
      <p>
        Con la geodesia moderna sabemos cuánto mide de verdad el cuadrante del meridiano:
        <b>unos 10.001.966 metros</b>. Es decir, <b>1.966 metros más</b> de los 10 millones que
        decía la definición. Repartido entre diez millones, eso significa que
        <b>cada metro se quedó 0,2 milímetros corto</b> (0,1966, para ser exactos).
      </p>
      <p>
        Puesto en cosas que se ven:
      </p>
      <ul>
        <li>En una mesa de <b>2 metros</b>, el error es de <b>0,4 mm</b>: nada.</li>
        <li>En <a href="/cuanto-mide-un-maraton/"><b>un maratón</b></a> (42,195 km) se acumulan
          <b>8 metros</b>.</li>
        <li>En los <a href="/distancias/?d=505&u=km&lat=40.4168&lon=-3.7038&z=6">505 km de
          Madrid a Barcelona</a>, <b>99 metros</b>.</li>
        <li>Y del ecuador al polo, los <b>1.966 metros</b> de partida: casi dos kilómetros de más.</li>
      </ul>
      <p>
        Lo llamativo es que ese error <b>ya no se puede corregir</b>, y no por pereza. Cuando en
        1799 se fabricó la barra de platino patrón, la unidad dejó de ser «la diezmillonésima parte
        del meridiano» para ser, en la práctica, «la longitud de esta barra». Todas las
        redefiniciones posteriores —la de 1889, la de 1960, la de 1983— se calcularon
        <b>para conservar exactamente la longitud que ya existía</b>, porque cambiarla habría
        invalidado de golpe todos los planos, todas las máquinas y todos los patrones del mundo.
        El metro de la velocidad de la luz, la unidad mejor definida de la historia, lleva dentro
        el error de dos astrónomos del siglo XVIII con un mal día en Montjuïc.
      </p>

      <h2>España estuvo en la sala: Císcar y Pedrayes</h2>
      <p>
        El metro no lo cerró Francia sola. En 1798 se convocó en París un
        <b>congreso internacional</b> para revisar los cálculos y fijar los patrones definitivos, el
        primer organismo científico internacional de la historia. España mandó a dos: el marino y
        matemático valenciano <b>Gabriel Císcar</b> y el matemático asturiano
        <b>Agustín de Pedrayes</b>, nombrado por el Ministerio de Estado el 12 de septiembre de 1798.
      </p>
      <p>
        El dictamen de <b>1799</b> fijó el metro en <b>443,296 líneas</b> de la toesa de París —el
        provisional de 1793 eran 443,44, así que el arco de Delambre y Méchain lo acortó unas tres
        décimas de milímetro— y se depositó en los Archivos de la República la barra de platino que
        se conoce como <b><i>mètre des Archives</i></b>. Ese es el metro que heredamos.
      </p>
      <p>
        España tardaría medio siglo en usarlo: la <b>Ley de Pesas y Medidas del 19 de julio de
        1849</b> lo hizo legal, la obligatoriedad se aplazó siete veces y la implantación real se
        arrastró hasta cerca de 1880. Pero sí estuvo desde el primer minuto en el club
        internacional: España es uno de los <b>17 países que firmaron la Convención del Metro el 20
        de mayo de 1875</b> en París, el tratado que creó la Oficina Internacional de Pesas y
        Medidas y que sigue gobernando el sistema hoy.
      </p>

      <h2>De una barra de platino a la velocidad de la luz</h2>
      <p>
        El metro se ha redefinido cuatro veces, y cada una persigue lo mismo: quitarle precisión al
        objeto y dársela a la naturaleza.
      </p>
      <table class="equiv-table">
        <thead><tr><th>Año</th><th>Qué era un metro</th><th>Problema que resolvía</th></tr></thead>
        <tbody>
          <tr><td><b>1791</b></td><td>La diezmillonésima parte del cuadrante del meridiano de París</td><td>Una unidad que no dependiera de ningún rey</td></tr>
          <tr><td><b>1799</b></td><td>La longitud del <i>mètre des Archives</i>, una barra de platino</td><td>Tener algo con lo que comparar de verdad</td></tr>
          <tr><td><b>1889</b></td><td>El prototipo internacional de platino iridiado (90 % / 10 %), con sección en forma de X</td><td>Una aleación estable y una sección que no se comba</td></tr>
          <tr><td><b>1960</b></td><td>1.650.763,73 longitudes de onda de una raya naranja del kriptón 86</td><td>Cualquier laboratorio podía reproducirlo sin viajar a París</td></tr>
          <tr><td><b>1983</b></td><td>Lo que recorre la luz en el vacío en 1/299.792.458 de segundo</td><td>Fijar la velocidad de la luz y medir con láser</td></tr>
        </tbody>
      </table>
      <p>
        La definición de 1983, que es la vigente, tiene una elegancia particular: <b>ya no se mide
        la velocidad de la luz</b>. Se le asigna el valor exacto de 299.792.458 metros por segundo y
        es el metro el que se deduce de ahí. Dicho al revés, <b>la luz tarda 3,34 nanosegundos en
        recorrer un metro</b>, y esa es hoy la definición de la unidad. La revisión del SI de 2019
        la mantuvo intacta y entró en vigor, con puntería, el 20 de mayo: el 144º aniversario de la
        Convención del Metro.
      </p>

      <h2>Un metro en cosas que conoces</h2>
      <ul>
        <li><b>Un paso largo</b> de una persona adulta anda por el metro justo; los
          <a href="/cuanto-son-10000-pasos/">10.000 pasos</a> salen a unos 0,75 m cada uno.</li>
        <li><b>La red de tenis</b> mide 91,4 cm en el centro: no es casualidad, es
          <a href="${conv}?d=1&u=yd">una yarda exacta</a>.</li>
        <li><b>La portería de fútbol</b> mide 2,44 × 7,32 m, cifras rarísimas en métrico y redondas
          en el sistema en el que se inventó: 8 pies de alto por 8 yardas de ancho.</li>
        <li><b>Una persona de 1,75 m</b> mide <a href="${conv}?d=1,75&u=m">5 pies y 9 pulgadas</a>.</li>
        <li><b>Un paso doble romano</b>, la unidad con la que se midió
          <a href="/que-es-una-milla/">la milla</a>, eran 1,48 m.</li>
      </ul>

      <h2>Tabla de conversión rápida</h2>
      <table class="equiv-table">
        <thead><tr><th>Metros</th><th>Sistema imperial</th><th>Qué es</th></tr></thead>
        <tbody>
          <tr><td><a href="${conv}?d=1&u=m">1 metro</a></td><td>3,281 pies · 39,37 pulgadas</td><td>La unidad base del SI</td></tr>
          <tr><td><a href="${conv}?d=0,3048&u=m">0,3048 m</a></td><td>1 pie exacto</td><td>Definido en metros desde 1959</td></tr>
          <tr><td><a href="${conv}?d=0,9144&u=m">0,9144 m</a></td><td>1 yarda exacta</td><td>De ahí salen el pie y la pulgada</td></tr>
          <tr><td><a href="${conv}?d=1,8288&u=m">1,8288 m</a></td><td>6 pies</td><td>«Six feet», la altura de las películas</td></tr>
          <tr><td><a href="${conv}?d=1000&u=m">1.000 m</a></td><td>0,621 millas</td><td>Un kilómetro</td></tr>
          <tr><td><a href="${conv}?d=1852&u=m">1.852 m</a></td><td>1 <a href="/cuanto-es-una-milla-nautica/">milla náutica</a></td><td>Un minuto de arco de meridiano</td></tr>
        </tbody>
      </table>
      <p>
        Y una nota que explica media serie: <b>el pie, la pulgada y la yarda se definen en metros</b>
        desde el acuerdo internacional de 1959. El sistema imperial lleva casi setenta años midiendo
        con el metro sin decirlo.
      </p>

      <h2>Preguntas frecuentes sobre el origen del metro</h2>
      <dl class="faq">
        <dt>¿De dónde viene el metro?</dt>
        <dd>De la Tierra. En 1791 la Academia de Ciencias francesa lo definió como la
          diezmillonésima parte del cuadrante del meridiano que pasa por París, del Polo Norte al
          ecuador. Para saber cuánto era eso, Delambre y Méchain midieron el arco entre
          <a href="${arc}">Dunkerque y Barcelona</a> entre 1792 y 1798.</dd>

        <dt>¿Quién inventó el metro?</dt>
        <dd>No fue una persona sino una comisión de la Academia de Ciencias francesa, en 1791, en
          plena Revolución. Quienes lo midieron sobre el terreno fueron los astrónomos
          Jean-Baptiste Delambre, que hizo el tramo Dunkerque-Rodez, y Pierre Méchain, el tramo
          Rodez-Barcelona. Los patrones definitivos los fijó un congreso internacional en París en
          1799 en el que España estuvo representada por Gabriel Císcar y Agustín de Pedrayes.</dd>

        <dt>¿Por qué el metro mide exactamente lo que mide?</dt>
        <dd>Porque salió de una medición con un error. El cuadrante del meridiano mide en realidad
          unos 10.001.966 metros, no 10 millones, así que el metro se quedó unos 0,2 milímetros
          corto. Ese error nunca se corrigió: desde 1799 la unidad es la longitud del patrón
          físico, y todas las redefiniciones posteriores se hicieron para conservarla, no para
          arreglarla.</dd>

        <dt>¿Cuál es la definición actual del metro?</dt>
        <dd>Desde 1983, el metro es la distancia que recorre la luz en el vacío en 1/299.792.458 de
          segundo. Dicho al revés, la luz tarda 3,34 nanosegundos en recorrer un metro. La
          velocidad de la luz ya no se mide: se le asigna ese valor exacto y el metro se deduce de
          él.</dd>

        <dt>¿Por qué no se definió el metro con un péndulo?</dt>
        <dd>Era la propuesta de Talleyrand en 1790: la longitud del péndulo que bate segundos a 45°
          de latitud. Se descartó porque la gravedad varía con la latitud y la altitud, así que el
          péndulo daría longitudes distintas en cada sitio. Ese péndulo mide 993,6 milímetros, así
          que el metro habría sido 6,4 milímetros más corto.</dd>

        <dt>¿Cuándo se adoptó el metro en España?</dt>
        <dd>La Ley de Pesas y Medidas del 19 de julio de 1849 lo hizo legal en todos los dominios
          españoles, pero la obligatoriedad se aplazó siete veces y la implantación real se arrastró
          hasta cerca de 1880. España sí fue uno de los 17 países que firmaron la Convención del
          Metro el 20 de mayo de 1875.</dd>

        <dt>¿Cuántos pies tiene un metro?</dt>
        <dd>Un metro son 3,281 pies y 39,37 pulgadas. A la inversa,
          <a href="/de-donde-viene-el-pie/">un pie son 0,3048 metros exactos</a> y una pulgada 2,54
          centímetros, valores fijados por el acuerdo internacional de la yarda y la libra de
          1959.</dd>
      </dl>
      <p>
        ¿Quieres el número y ya? El <a href="${conv}?d=1&u=m">conversor de distancias</a> pasa
        metros a pies, yardas, millas o millas náuticas. ¿Quieres verlo? Escribe una distancia en la
        <a href="/distancias/">herramienta de distancias</a> y se dibuja a escala sobre tu ciudad.
        Y si quieres la historia completa —la milla, el pie, la legua y por qué no nos ponemos de
        acuerdo—, está en <a href="${hub}">las unidades de distancia</a>.
      </p>`;
  return {
    section: 'distancias', lang: 'es', key: 'origen-del-metro', ha: 0,
    family: 'distancias', published: '2026-09-14', modified: '2026-09-24',
    slug: 'origen-del-metro',
    path: METRE_ALTERNATES.es, alternates: METRE_ALTERNATES,
    dist: 1075, distUnit: 'km',
    presetExtra: ' var PRESET_ZOOM = 4; var PRESET_LAT = 41.3874; var PRESET_LON = 2.1686;',
    title: 'El origen del metro: por qué mide lo que mide | Hectareómetro',
    description: 'El metro se definió en 1791 como la diezmillonésima parte del cuadrante del meridiano. Delambre y Méchain tardaron siete años en medir el arco entre Dunkerque y Barcelona, se equivocaron, y el metro sigue siendo 0,2 mm más corto de lo que debía.',
    h1: 'El origen del metro',
    intro,
    question: '¿De dónde viene el metro?',
    answer: 'De la Tierra. En 1791 la Academia de Ciencias francesa definió el metro como la diezmillonésima parte del cuadrante del meridiano que pasa por París, del Polo Norte al ecuador. Delambre y Méchain midieron el arco entre Dunkerque y Barcelona entre 1792 y 1798, y desde 1983 el metro es la distancia que recorre la luz en el vacío en 1/299.792.458 de segundo.',
    faqs: [
      { q: '¿De dónde viene el metro?', a: 'De la Tierra. En 1791 la Academia de Ciencias francesa lo definió como la diezmillonésima parte del cuadrante del meridiano que pasa por París, del Polo Norte al ecuador. Para saber cuánto era eso, Delambre y Méchain midieron el arco entre Dunkerque y Barcelona entre 1792 y 1798.' },
      { q: '¿Quién inventó el metro?', a: 'No fue una persona sino una comisión de la Academia de Ciencias francesa, en 1791, en plena Revolución. Quienes lo midieron sobre el terreno fueron los astrónomos Jean-Baptiste Delambre, que hizo el tramo Dunkerque-Rodez, y Pierre Méchain, el tramo Rodez-Barcelona. Los patrones definitivos los fijó un congreso internacional en París en 1799 en el que España estuvo representada por Gabriel Císcar y Agustín de Pedrayes.' },
      { q: '¿Por qué el metro mide exactamente lo que mide?', a: 'Porque salió de una medición con un error. El cuadrante del meridiano mide en realidad unos 10.001.966 metros, no 10 millones, así que el metro se quedó unos 0,2 milímetros corto. Ese error nunca se corrigió: desde 1799 la unidad es la longitud del patrón físico, y todas las redefiniciones posteriores se hicieron para conservarla, no para arreglarla.' },
      { q: '¿Cuál es la definición actual del metro?', a: 'Desde 1983, el metro es la distancia que recorre la luz en el vacío en 1/299.792.458 de segundo. Dicho al revés, la luz tarda 3,34 nanosegundos en recorrer un metro. La velocidad de la luz ya no se mide: se le asigna ese valor exacto y el metro se deduce de él.' },
      { q: '¿Por qué no se definió el metro con un péndulo?', a: 'Era la propuesta de Talleyrand en 1790: la longitud del péndulo que bate segundos a 45° de latitud. Se descartó porque la gravedad varía con la latitud y la altitud, así que el péndulo daría longitudes distintas en cada sitio. Ese péndulo mide 993,6 milímetros, así que el metro habría sido 6,4 milímetros más corto.' },
      { q: '¿Cuándo se adoptó el metro en España?', a: 'La Ley de Pesas y Medidas del 19 de julio de 1849 lo hizo legal en todos los dominios españoles, pero la obligatoriedad se aplazó siete veces y la implantación real se arrastró hasta cerca de 1880. España sí fue uno de los 17 países que firmaron la Convención del Metro el 20 de mayo de 1875.' },
      { q: '¿Cuántos pies tiene un metro?', a: 'Un metro son 3,281 pies y 39,37 pulgadas. A la inversa, un pie son 0,3048 metros exactos y una pulgada 2,54 centímetros, valores fijados por el acuerdo internacional de la yarda y la libra de 1959.' },
    ],
    linkLabel: 'El origen del metro',
  };
  }
  const conv = '/en/kilometers-to-miles/';
  const hub = '/en/distance-units/';
  const arc = '/en/distances/?d=1075&u=km&lat=51.0344&lon=2.3768&z=4';
  const intro = `      <p>
        <b>The metre was born in 1791 and it came out of the Earth</b>: it was defined as one
        ten-millionth of the distance from the North Pole to the equator along the meridian through
        Paris. Which means that, by definition, that quadrant of meridian is <b>10,000 kilometres</b>
        long. Nobody had measured it yet.
      </p>
      <p>
        The circle on the map has a radius of <b><a href="${arc}">1,075 kilometres</a></b> and is
        centred on Dunkirk: its edge runs through Barcelona. That is exactly the stretch of meridian
        that <b>Jean-Baptiste Delambre and Pierre Méchain</b> set out to triangulate in 1792 in
        order to find out how long a metre was — one tenth of the quadrant, with the rest
        extrapolated. It took them seven years, they got it slightly wrong, and that error is still
        inside the unit today. This article is part of
        <a href="${hub}">the distance units and where they come from</a>; its opposite number is
        <a href="/en/what-is-a-mile/">the mile</a>, which was built the other way round.
      </p>

      <h2>Why the metre had to be invented</h2>
      <p>
        Before the metre, France ran on roughly <b>800 names of units</b> covering, historians
        reckon, more than <b>250,000 distinct values</b>: the same word meant a different amount in
        every town. A <i>pinte</i> in Paris was 0.93 litres; in Saint-Denis, ten kilometres away, it
        was 1.46. One guild's foot was not the next guild's foot, and the grain measure changed from
        village to village, almost always in favour of the lord who defined it. Measuring was a way
        of charging.
      </p>
      <p>
        All those units shared one flaw: they came from the human body or from human work — the
        foot, the cubit, the pace, the furrow — and so <b>there was nothing to check them against</b>.
        The revolutionary idea, in the literal sense, was to look for a standard that sat outside
        the argument: something anyone, in any country and in any century, could go and measure
        again. The full story of the older units is in
        <a href="${hub}">the foot, the league and the other distance units</a>.
      </p>

      <h2>The metre that was nearly a pendulum</h2>
      <p>
        In <b>1790</b> Talleyrand put the simplest solution to the Assembly: define the unit as the
        length of a <b>seconds pendulum</b> at 45° of latitude — the one that takes a second per
        swing. It is an experiment that fits in a room and that anyone can repeat with a string, a
        weight and a clock.
      </p>
      <p>
        The Academy of Sciences turned it down for an awkward reason: <b>gravity is not the same
        everywhere</b>. It varies with latitude and with altitude, so the pendulum would measure
        slightly different lengths in Paris, in Quito or on a mountain top, and the unit would
        depend on where you stood. Defining a length through a time also meant fixing the second
        first, and the second came from the calendar of the old regime.
      </p>
      <p>
        The entertaining part is how close it was: a seconds pendulum is
        <b><a href="${conv}?d=0.9936&u=m">993.6 millimetres</a></b> long under standard gravity. Had
        Talleyrand's proposal won, the metre would be <b>6.4 millimetres shorter</b> than it is, and
        everything built on it — the kilometre, the litre, the kilogram — would be shifted by the
        same proportion.
      </p>

      <h2>1791: measuring with the planet</h2>
      <p>
        The Academy chose the meridian. The metre would be <b>one ten-millionth of the quadrant</b>
        of the meridian through Paris, from the North Pole to the equator. Why ten million and not
        some other figure is the least heroic and most practical part of the story: that fraction
        was known to give a length close to the measuring rods already in daily use, so the new unit
        would not feel alien. The name came from the Greek <i>metron</i>, “a measure”.
      </p>
      <p>
        The plan had an obvious hole: nobody could walk from Paris to the North Pole. What could be
        done was to measure a section of meridian very precisely, work out how many degrees it
        spanned and extrapolate the rest. The arc chosen ran from <b>Dunkirk to Barcelona</b>: about
        <b>1,075 kilometres</b>, one tenth of the quadrant, almost all of it French, crossed by the
        Paris meridian, with both ends at sea level and straddling the 45th parallel so that the
        flattening of the Earth would cancel out.
      </p>

      <h2>Seven years, a war and two astronomers</h2>
      <p>
        They left Paris in <b>June 1792</b>. <b>Delambre</b> took the northern half,
        <b>Dunkirk to Rodez</b>, 742.7 kilometres; <b>Méchain</b> the southern one,
        <b>Rodez to Barcelona</b>, 333 kilometres. The method was <b>triangulation</b>: chaining
        triangles between steeples, towers and summits, measuring one single baseline by hand with
        platinum rules and deriving every other distance by trigonometry, without touching the
        ground again.
      </p>
      <p>
        The timing could not have been worse. France was in the middle of the Revolution and, soon
        after, at war with Spain. Two men climbing church towers with brass instruments and signal
        flags looked, to any villager, like spies. Delambre was stopped again and again and had to
        produce safe-conducts signed by officials who had since been guillotined; in late 1793 the
        Committee of Public Safety <b>threw him off the weights and measures commission itself</b>,
        along with Borda, Laplace, Coulomb and Lavoisier, for being insufficiently republican —
        Lavoisier, the commission's treasurer, went to the guillotine on 8 May 1794.
        <b>Méchain was arrested on suspicion that his instruments were weapons</b> and, once war
        broke out, was <b>interned in Barcelona</b>: he left for Italy and could not return to
        France until <b>1795</b>.
      </p>
      <p>
        They were back in Paris with the data <b>at the end of November 1798</b>. Seven years to
        measure a thousand kilometres.
      </p>

      <h2>The error Méchain never dared to report</h2>
      <p>
        Stuck in Barcelona, Méchain used the time to measure the latitude of the castle of
        <b>Montjuïc</b> with extreme care. Then he measured it again. And the two results
        <b>did not agree</b>: the gap was a few seconds of arc, invisible to anyone but him, yet
        enough to make the figure that was about to define the world's unit of length untrustworthy.
      </p>
      <p>
        He said nothing. He tidied the notebooks, handed over the good number and spent the rest of
        his life trying to prove to himself that he had not been wrong. He ended up going back to
        Spain to extend the arc southwards to the Balearics, hoping the new figures would bury
        the old ones. He died there of <b>yellow fever</b> on <b>20 September 1804, in Castellón de
        la Plana</b>. Delambre inherited the notebooks, understood what had happened, published the
        data and locked the rest away at the Paris Observatory, where it surfaced a century and a
        half later.
      </p>
      <p>
        It is worth being clear about this: Méchain's error was not faked results, it was a
        <b>physical problem nobody yet knew how to handle</b>. The vertical marked by a plumb line
        does not point exactly at the centre of the Earth when there is a mountain next to it — what
        is now called deflection of the vertical — and Montjuïc, with the sea on one side and the
        hills on the other, is a superb place for that to happen.
      </p>

      <h2>The 0.2 millimetres still inside the metre</h2>
      <p>
        Modern geodesy knows how long the meridian quadrant really is: about
        <b>10,001,966 metres</b>. That is <b>1,966 metres more</b> than the ten million the
        definition called for. Spread across ten million, it means <b>every metre came out 0.2
        millimetres short</b> (0.1966, to be precise).
      </p>
      <p>
        Put into things you can see:
      </p>
      <ul>
        <li>On a <b>2-metre</b> table the error is <b>0.4 mm</b>: nothing.</li>
        <li>Over <a href="/en/how-long-is-a-marathon/"><b>a marathon</b></a> (42.195 km) it adds up
          to <b>8 metres</b>.</li>
        <li>Over the <a href="/en/distances/?d=505&u=km&lat=40.4168&lon=-3.7038&z=6">505 km from
          Madrid to Barcelona</a>, <b>99 metres</b>.</li>
        <li>And from the equator to the pole, the original <b>1,966 metres</b>: nearly two
          kilometres too many.</li>
      </ul>
      <p>
        The striking part is that the error <b>can no longer be corrected</b>, and not out of
        laziness. When the platinum standard bar was made in 1799, the unit stopped being “one
        ten-millionth of the meridian” and became, in practice, “the length of this bar”. Every
        later redefinition — 1889, 1960, 1983 — was calculated <b>to preserve exactly the length
        that already existed</b>, because changing it would have invalidated every drawing, every
        machine and every standard in the world overnight. The metre of the speed of light, the best
        defined unit in history, carries inside it the error of two eighteenth-century astronomers
        having a bad day on Montjuïc.
      </p>

      <h2>From a platinum bar to the speed of light</h2>
      <p>
        The metre has been redefined four times, and each redefinition does the same thing: take
        precision away from the object and hand it to nature.
      </p>
      <table class="equiv-table">
        <thead><tr><th>Year</th><th>What a metre was</th><th>What it fixed</th></tr></thead>
        <tbody>
          <tr><td><b>1791</b></td><td>One ten-millionth of the quadrant of the Paris meridian</td><td>A unit that depended on no king</td></tr>
          <tr><td><b>1799</b></td><td>The length of the <i>mètre des Archives</i>, a platinum bar</td><td>Something you could actually compare against</td></tr>
          <tr><td><b>1889</b></td><td>The international prototype metre, platinum-iridium (90%/10%) with an X-shaped cross section</td><td>A stable alloy and a section that does not sag</td></tr>
          <tr><td><b>1960</b></td><td>1,650,763.73 wavelengths of an orange line of krypton-86</td><td>Any laboratory could reproduce it without travelling to Paris</td></tr>
          <tr><td><b>1983</b></td><td>The path light travels in vacuum in 1/299,792,458 of a second</td><td>Fixing the speed of light and measuring with lasers</td></tr>
        </tbody>
      </table>
      <p>
        The 1983 definition, which is the one in force, has a particular elegance: <b>the speed of
        light is no longer measured</b>. It is assigned the exact value of 299,792,458 metres per
        second, and the metre is derived from it. Put the other way round, <b>light takes 3.34
        nanoseconds to travel one metre</b>, and that is today's definition of the unit. The 2019
        revision of the SI left it untouched and came into force, neatly, on 20 May: the 144th
        anniversary of the Metre Convention.
      </p>

      <h2>Spain, Britain and the club of the metre</h2>
      <p>
        The metre was not settled by France alone. In 1798 an <b>international congress</b> met in
        Paris to check the calculations and fix the definitive standards — arguably the first
        international scientific body in history. Spain, whose coastline had supplied the southern
        end of the arc, sent two delegates: the Valencian naval officer and mathematician
        <b>Gabriel Císcar</b> and the Asturian mathematician <b>Agustín de Pedrayes</b>.
      </p>
      <p>
        The <b>1799</b> verdict set the metre at <b>443.296 lines</b> of the toise of Paris — the
        1793 provisional value had been 443.44, so the Delambre and Méchain arc shortened it by
        about three tenths of a millimetre — and the platinum bar known as the
        <b><i>mètre des Archives</i></b> was deposited in the national archives. That is the metre
        we inherited.
      </p>
      <p>
        Britain and the United States stayed out of the metric system, but not out of the club: the
        <b>Metre Convention, signed in Paris on 20 May 1875</b> by seventeen states, created the
        International Bureau of Weights and Measures, and the United States was a founding
        signatory. Since the International Yard and Pound Agreement of <b>1959</b>, the yard has
        been exactly 0.9144 metres — which is to say that
        <a href="/en/what-is-a-mile/">the mile</a>, the foot and the inch are all defined in metres.
      </p>

      <h2>A metre in things you know</h2>
      <ul>
        <li><b>A long stride</b> by an adult is about a metre; the
          <a href="/en/how-far-is-10000-steps/">10,000 steps</a> work out at roughly 0.75 m each.</li>
        <li><b>A tennis net</b> is 91.4 cm at the centre — not a coincidence, that is
          <a href="${conv}?d=1&u=yd">exactly one yard</a>.</li>
        <li><b>A football goal</b> is 2.44 × 7.32 m, absurd numbers in metric and round ones in the
          system that invented it: 8 feet high by 8 yards wide.</li>
        <li><b>Someone 1.75 m tall</b> is <a href="${conv}?d=1.75&u=m">5 feet 9 inches</a>.</li>
        <li><b>A Roman double pace</b>, the unit that measured
          <a href="/en/what-is-a-mile/">the mile</a>, was 1.48 m.</li>
      </ul>

      <h2>Quick conversion table</h2>
      <table class="equiv-table">
        <thead><tr><th>Metres</th><th>Imperial</th><th>What it is</th></tr></thead>
        <tbody>
          <tr><td><a href="${conv}?d=1&u=m">1 metre</a></td><td>3.281 feet · 39.37 inches</td><td>The SI base unit</td></tr>
          <tr><td><a href="${conv}?d=0.3048&u=m">0.3048 m</a></td><td>1 foot exactly</td><td>Defined in metres since 1959</td></tr>
          <tr><td><a href="${conv}?d=0.9144&u=m">0.9144 m</a></td><td>1 yard exactly</td><td>The foot and the inch derive from it</td></tr>
          <tr><td><a href="${conv}?d=1.8288&u=m">1.8288 m</a></td><td>6 feet</td><td>The height of the movies</td></tr>
          <tr><td><a href="${conv}?d=1000&u=m">1,000 m</a></td><td>0.621 miles</td><td>A kilometre</td></tr>
          <tr><td><a href="${conv}?d=1852&u=m">1,852 m</a></td><td>1 <a href="/en/how-long-is-a-nautical-mile/">nautical mile</a></td><td>One minute of arc of a meridian</td></tr>
        </tbody>
      </table>
      <p>
        And a note that explains half of this series: <b>the foot, the inch and the yard are defined
        in metres</b>. The imperial system has been measuring with the metre, quietly, for nearly
        seventy years.
      </p>

      <h2>Frequently asked questions about the origin of the metre</h2>
      <dl class="faq">
        <dt>Where does the metre come from?</dt>
        <dd>From the Earth. In 1791 the French Academy of Sciences defined it as one ten-millionth
          of the quadrant of the meridian through Paris, from the North Pole to the equator. To find
          out how long that was, Delambre and Méchain measured the arc between
          <a href="${arc}">Dunkirk and Barcelona</a> between 1792 and 1798.</dd>

        <dt>Who invented the metre?</dt>
        <dd>Not one person but a commission of the French Academy of Sciences, in 1791, during the
          Revolution. The men who measured it on the ground were the astronomers Jean-Baptiste
          Delambre, who covered Dunkirk to Rodez, and Pierre Méchain, who covered Rodez to
          Barcelona. The definitive standards were fixed by an international congress in Paris in
          1799.</dd>

        <dt>Why is the metre exactly the length it is?</dt>
        <dd>Because it came out of a measurement with an error in it. The meridian quadrant is
          really about 10,001,966 metres, not ten million, so the metre ended up roughly 0.2
          millimetres short. The error was never corrected: from 1799 the unit was the length of the
          physical standard, and every later redefinition was made to preserve that length rather
          than fix it.</dd>

        <dt>What is the current definition of the metre?</dt>
        <dd>Since 1983, the metre is the distance light travels in vacuum in 1/299,792,458 of a
          second. Put the other way round, light takes 3.34 nanoseconds to cover one metre. The
          speed of light is no longer measured: it is assigned that exact value and the metre is
          derived from it.</dd>

        <dt>Why was the metre not defined with a pendulum?</dt>
        <dd>That was Talleyrand's 1790 proposal: the length of the pendulum that beats seconds at
          45° of latitude. It was dropped because gravity varies with latitude and altitude, so the
          pendulum would give a different length in every place. That pendulum is 993.6 millimetres
          long, so the metre would have been 6.4 millimetres shorter.</dd>

        <dt>How many feet are in a metre?</dt>
        <dd>A metre is 3.281 feet and 39.37 inches. The other way round,
          <a href="/en/where-the-foot-comes-from/">a foot is exactly 0.3048 metres</a> and an inch
          2.54 centimetres, values fixed by the International Yard and Pound Agreement of
          1959.</dd>

        <dt>Is it metre or meter?</dt>
        <dd>Both spell the same unit. “Metre” is the international spelling used by the BIPM and in
          British English; “meter” is the American spelling. The symbol is the same everywhere: a
          lowercase m, with no full stop and no plural s.</dd>
      </dl>
      <p>
        Just want the number? The <a href="${conv}?d=1&u=m">distance converter</a> turns metres into
        feet, yards, miles or nautical miles. Want to see it? Type a distance into the
        <a href="/en/distances/">distances tool</a> and it is drawn to scale over your city, or
        <a href="/en/measure-distance/">measure a distance</a> point by point on the map. And if you
        want the whole story — the mile, the foot, the league and why we still cannot agree — it is
        in <a href="${hub}">the distance units</a>.
      </p>`;
  return {
    section: 'distancias', lang: 'en', key: 'origen-del-metro', ha: 0,
    family: 'distancias', published: '2026-09-14', modified: '2026-09-24',
    slug: 'origin-of-the-metre',
    path: METRE_ALTERNATES.en, alternates: METRE_ALTERNATES,
    dist: 1075, distUnit: 'km',
    presetExtra: ' var PRESET_ZOOM = 4; var PRESET_LAT = 51.0344; var PRESET_LON = 2.3768;',
    title: 'The origin of the metre: why it is the length it is | Hectareometer',
    description: 'The metre was defined in 1791 as one ten-millionth of the meridian quadrant. Delambre and Méchain spent seven years measuring the arc from Dunkirk to Barcelona, got it slightly wrong, and the metre is still 0.2 mm shorter than it should be.',
    h1: 'The origin of the metre',
    intro,
    question: 'Where does the metre come from?',
    answer: 'From the Earth. In 1791 the French Academy of Sciences defined the metre as one ten-millionth of the quadrant of the meridian through Paris, from the North Pole to the equator. Delambre and Méchain measured the arc between Dunkirk and Barcelona between 1792 and 1798, and since 1983 the metre has been the distance light travels in vacuum in 1/299,792,458 of a second.',
    faqs: [
      { q: 'Where does the metre come from?', a: 'From the Earth. In 1791 the French Academy of Sciences defined it as one ten-millionth of the quadrant of the meridian through Paris, from the North Pole to the equator. To find out how long that was, Delambre and Méchain measured the arc between Dunkirk and Barcelona between 1792 and 1798.' },
      { q: 'Who invented the metre?', a: 'Not one person but a commission of the French Academy of Sciences, in 1791, during the Revolution. The men who measured it on the ground were the astronomers Jean-Baptiste Delambre, who covered Dunkirk to Rodez, and Pierre Méchain, who covered Rodez to Barcelona. The definitive standards were fixed by an international congress in Paris in 1799.' },
      { q: 'Why is the metre exactly the length it is?', a: 'Because it came out of a measurement with an error in it. The meridian quadrant is really about 10,001,966 metres, not ten million, so the metre ended up roughly 0.2 millimetres short. The error was never corrected: from 1799 the unit was the length of the physical standard, and every later redefinition was made to preserve that length rather than fix it.' },
      { q: 'What is the current definition of the metre?', a: 'Since 1983, the metre is the distance light travels in vacuum in 1/299,792,458 of a second. Put the other way round, light takes 3.34 nanoseconds to cover one metre. The speed of light is no longer measured: it is assigned that exact value and the metre is derived from it.' },
      { q: 'Why was the metre not defined with a pendulum?', a: "That was Talleyrand's 1790 proposal: the length of the pendulum that beats seconds at 45° of latitude. It was dropped because gravity varies with latitude and altitude, so the pendulum would give a different length in every place. That pendulum is 993.6 millimetres long, so the metre would have been 6.4 millimetres shorter." },
      { q: 'How many feet are in a metre?', a: 'A metre is 3.281 feet and 39.37 inches. The other way round, a foot is exactly 0.3048 metres and an inch 2.54 centimetres, values fixed by the International Yard and Pound Agreement of 1959.' },
      { q: 'Is it metre or meter?', a: 'Both spell the same unit. “Metre” is the international spelling used by the BIPM and in British English; “meter” is the American spelling. The symbol is the same everywhere: a lowercase m, with no full stop and no plural s.' },
    ],
    linkLabel: 'The origin of the metre',
  };
}


// ---- SPOKE · ¿De dónde viene el pie? ---------------------------------------
//
// Tercer spoke del hub /unidades-de-distancia/ (serie «El origen de las
// unidades», bloque B). Reparto de intención: la consulta «pies a metros» la
// sirve el conversor /kilometros-a-millas/; este artículo sirve «de dónde
// viene el pie», «por qué doce pulgadas» y «cuánto mide un pie de verdad».
// Artículo bilingüe de DIST_ARTICLES: no toca navbar ni footer.
//
// Datos validados 2026-09-24 (web):
// - Pie internacional = 0,3048 m exactos; pulgada = 25,4 mm exactos, del
//   International Yard and Pound Agreement firmado el 1 de julio de 1959 por
//   seis países: Estados Unidos, Reino Unido, Canadá, Australia, Nueva Zelanda
//   y Sudáfrica (yarda = 0,9144 m).
//   https://en.wikipedia.org/wiki/International_yard_and_pound
// - Valores previos: pie imperial británico 0,3047997 m; US survey foot
//   1200/3937 m = 0,30480061 m (unas 2 partes por millón más largo).
//   El US survey foot se retiró el 1 de enero de 2023 (NIST).
//   https://www.nist.gov/news-events/news/2023/01/new-years-eve-2023-marked-retirement-us-survey-foot
// - La pulgada de 25,4 mm ya era estándar industrial antes del tratado: la
//   British Standards Institution la adoptó en 1930 y la American Standards
//   Association en 1933 (galgas de Johansson).
//   https://en.wikipedia.org/wiki/Inch
// - Pie real de un adulto: ~15,3 % de la estatura; una persona de 175 cm tiene
//   un pie de ~268 mm. El pie histórico varió entre 250 y 335 mm según el país.
//   Pes romano ~296 mm; pie griego ~302 mm (rango 270-350); pie «bélgico» o
//   norte-alemán 335 mm; pied du roi francés 324,84 mm.
//   Griegos y romanos dividían el pie en 16 dedos; los romanos añadieron
//   después la división en 12 unciae. https://en.wikipedia.org/wiki/Foot_(unit)
// - Jacob Köbel (1535) describe el método de los dieciséis hombres: «Ponte a la
//   puerta de una iglesia un domingo y haz que se detengan 16 hombres, altos y
//   bajos, según vayan saliendo al acabar el oficio; que pongan el pie
//   izquierdo uno detrás de otro, y la longitud así obtenida será una percha
//   justa y legal para medir la tierra, y la dieciseisava parte de ella será el
//   pie justo y legal». https://en.wikipedia.org/wiki/Foot_(unit)
// - Pulgada de tres granos de cebada «secos y redondos»: Composition of Yards
//   and Perches, atribuida a Eduardo II (h. 1324). El grano de cebada (1/3 de
//   pulgada, 8,47 mm) sigue siendo el paso de los números de calzado británicos
//   y estadounidenses. https://en.wikipedia.org/wiki/Barleycorn_(unit)
// - Etimología: «pulgada» viene de «pulgar», como el francés pouce y el
//   italiano pollice; «inch» viene del latín uncia, «la doceava parte».
//   https://en.wikipedia.org/wiki/Inch
// - Vitruvio, De architectura III.1: el pie es la sexta parte de la estatura,
//   y por eso el cuerpo perfecto mide seis pies.
//   https://penelope.uchicago.edu/Thayer/E/Roman/Texts/Vitruvius/3*.html
// - Pie castellano (o de Burgos) 0,278635 m = un tercio de la vara (0,835905 m),
//   dividido en 12 pulgadas de 23,22 mm o en 16 dedos; 20.000 pies castellanos
//   hacían una legua (5.572,7 m). Desapareció con la Ley de Pesas y Medidas del
//   19 de julio de 1849. https://es.wikipedia.org/wiki/Pie_castellano
// - Aviación: la OACI fija las altitudes y los niveles de vuelo en pies; Rusia
//   y varios países de la CEI pasaron a pies por encima de la altitud de
//   transición el 17 de noviembre de 2011, y China, Mongolia y Corea del Norte
//   siguen en metros. https://en.wikipedia.org/wiki/Flight_level
// - Tipografía: el punto Didot (h. 1783) es 1/72 de pulgada del rey, ~0,376 mm,
//   con 864 puntos por pied du roi; el punto actual de autoedición es 1/72 de
//   pulgada inglesa = 0,3528 mm.
//   https://en.wikipedia.org/wiki/Point_(typography)
// - Everest: 8.848,86 m = 29.032 pies (medición conjunta China-Nepal de 2020).
// - Contenedor ISO: 20 pies de largo (6,1 m), 8 de ancho (2,44 m) y 8 pies y
//   6 pulgadas de alto (2,59 m); el tráfico marítimo se cuenta en TEU, unidades
//   equivalentes a veinte pies. https://en.wikipedia.org/wiki/Foot_(unit)
const FOOT_ALTERNATES = {
  es: '/de-donde-viene-el-pie/',
  en: '/en/where-the-foot-comes-from/',
};

function footArticle(lang) {
  const es = lang === 'es';
  if (es) {
  const conv = '/kilometros-a-millas/';
  const hub = '/unidades-de-distancia/';
  const circle = '/distancias/?d=304.8&u=m&lat=40.4169&lon=-3.7033&z=15';
  const intro = `      <p>
        <b>Un pie son 0,3048 metros exactos</b>, o sea 30,48 centímetros. Lleva puesto el nombre
        de una parte del cuerpo y, sin embargo, <b>no mide lo que mide ningún pie</b>: el de un adulto de 1,75 m ronda los 26,8
        centímetros. Para que tu pie midiera un pie tendrías que medir casi <b>dos metros</b>.
      </p>
      <p>
        El círculo del mapa tiene <b><a href="${circle}">304,8 metros de radio</a></b>: mil pies
        clavados, centrados en el kilómetro cero de la Puerta del Sol, que es justo el sitio desde
        el que España mide sus carreteras en kilómetros. Este artículo forma parte de
        <a href="${hub}">las unidades de distancia y de dónde vienen</a>; su hermano por contraste
        es <a href="/origen-del-metro/">el metro</a>, que se hizo midiendo el planeta en vez de
        midiendo a una persona. Si solo quieres el número, el
        <a href="${conv}?d=1&u=ft">conversor de distancias</a> pasa pies a metros al instante.
      </p>

      <h2>Un pie no mide un pie</h2>
      <p>
        Empecemos por lo raro. El pie de un adulto mide, de media, un <b>15,3 % de su estatura</b>:
        una persona de 175 centímetros tiene un pie de unos <b>268 milímetros</b>. La unidad mide
        304,8. Es decir, que el pie oficial es un <b>14 % más largo</b> que el pie de la persona
        media, y eso no es un descuido: es lo que pasa cuando una unidad se hereda durante dos mil
        años y cada vez que alguien la fija, la fija un poco a su favor.
      </p>
      <p>
        Hay explicaciones razonables —se midió con el calzado puesto, se midió sobre el pie de
        alguien importante, se ajustó para que cuadrara con múltiplos cómodos— y ninguna está
        demostrada. Lo que sí está escrito es el ideal. <b>Vitruvio</b>, en el libro III de
        <i>De architectura</i>, dice que el pie es la <b>sexta parte de la estatura</b> y que por
        eso el cuerpo bien proporcionado mide exactamente <b>seis pies</b>. Seis pies son
        <b>1,8288 metros</b>, y el hombre de Vitruvio tendría entonces un pie de 30,5 centímetros.
        La proporción real es más bien de uno a seis y medio: el canon clásico es, literalmente, un
        poco largo de pies.
      </p>

      <h2>Cada reino tenía el suyo</h2>
      <p>
        Mientras la unidad se sacaba del cuerpo, no había forma de que dos sitios coincidieran. El
        pie histórico osciló entre los <b>250 y los 335 milímetros</b> según el país, y en muchos
        casos convivían dos o tres en la misma región según se estuviera midiendo tela, madera o
        tierra.
      </p>
      <table class="equiv-table">
        <thead><tr><th>Pie</th><th>Cuánto medía</th><th>Dónde</th></tr></thead>
        <tbody>
          <tr><td>Pie internacional</td><td>304,8 mm</td><td>El de hoy, desde 1959</td></tr>
          <tr><td><i>Pes</i> romano</td><td>~296 mm</td><td>Cinco pies hacían un paso; mil pasos, <a href="/que-es-una-milla/">una milla</a></td></tr>
          <tr><td>Pie griego</td><td>~302 mm</td><td>Cambiaba de ciudad en ciudad (270-350 mm)</td></tr>
          <tr><td>Pie castellano o de Burgos</td><td>278,6 mm</td><td>Un tercio de la vara; 20.000 hacían una legua</td></tr>
          <tr><td><i>Pied du roi</i></td><td>324,8 mm</td><td>Francia, hasta la Revolución</td></tr>
          <tr><td>Pie bélgico o norte-alemán</td><td>335 mm</td><td>Llegó a Inglaterra con los celtas o con los anglosajones</td></tr>
          <tr><td><i>US survey foot</i></td><td>304,80061 mm</td><td>Topografía en EE. UU. hasta 2023</td></tr>
        </tbody>
      </table>
      <p>
        Fíjate en el <b>pie castellano</b>: 27,86 centímetros, casi tres centímetros menos que el
        inglés. Se dividía en 12 pulgadas de 23,22 milímetros o en 16 dedos, tres pies hacían una
        <b>vara</b> (83,59 cm) y veinte mil pies hacían una
        <a href="/cuanto-es-una-legua/"><b>legua</b></a> de 5.572,7 metros. Con esa diferencia,
        un plano inglés y un plano castellano del mismo edificio daban números distintos aunque los
        dos dijeran «pies».
      </p>

      <h2>Dieciséis hombres a la puerta de la iglesia</h2>
      <p>
        La mejor receta que se conserva para fabricar un pie legal es de <b>1535</b> y la escribió
        el matemático alemán <b>Jacob Köbel</b>. Dice así:
      </p>
      <blockquote class="rules-quote" cite="https://en.wikipedia.org/wiki/Foot_(unit)">
        <p>
          Ponte a la puerta de una iglesia un domingo y haz que se detengan dieciséis hombres,
          altos y bajos, según vayan saliendo al acabar el oficio; que pongan el pie izquierdo uno
          detrás de otro, y la longitud así obtenida será una percha justa y legal para medir la
          tierra, y la dieciseisava parte de ella será el pie justo y legal.
        </p>
        <footer>— Jacob Köbel, <cite>Geometrei</cite>, 1535</footer>
      </blockquote>
      <p>
        Es una tontería preciosa y es, a la vez, <b>estadística</b>: al promediar dieciséis pies
        cualesquiera se anulan el gigante y el enano, y el pueblo de al lado que repita el
        procedimiento obtendrá un número parecido. Sin patrones, sin barras de platino y sin
        laboratorios, Köbel había encontrado la única forma honrada de estandarizar algo usando
        gente: usar a mucha gente.
      </p>

      <h2>Tres granos de cebada</h2>
      <p>
        El otro método clásico va por abajo, por la pulgada. Un texto inglés de hacia <b>1324</b>,
        que se atribuye a <b>Eduardo II</b>, define la pulgada como <b>tres granos de cebada</b>
        «secos y redondos» puestos en fila a lo largo; doce pulgadas hacen un pie y tres pies una
        yarda. Curiosamente, la misma idea aparece en Castilla: el <b>dedo</b> castellano se
        definía como cuatro granos de cebada.
      </p>
      <p>
        Y aquí viene lo mejor: <b>el grano de cebada sigue vivo</b>. Un tercio de pulgada son
        8,47 milímetros, y ese es exactamente el escalón entre dos números consecutivos de calzado
        británico o estadounidense. Cada vez que alguien calza un 42 y prueba un 43, está
        cambiando de talla en un grano de cebada medieval.
      </p>
      <p>
        La palabra también delata el origen: <b>pulgada</b> viene de <b>pulgar</b>, igual que el
        francés <i>pouce</i> y el italiano <i>pollice</i>. El inglés <i>inch</i> va por otro lado:
        viene del latín <i>uncia</i>, «la doceava parte», que es la misma palabra de la que sale la
        onza. Un idioma se quedó con el dedo y el otro con la fracción.
      </p>

      <h2>Por qué doce pulgadas y no diez</h2>
      <p>
        Griegos y romanos dividían el pie en <b>16 dedos</b>. Fueron los romanos quienes añadieron
        después la división en <b>12 unciae</b>, y esa es la que ganó. No es casualidad ni
        cabezonería: <b>12 se divide entre 2, 3, 4 y 6</b>, y 10 solo entre 2 y 5. Para un
        carpintero que necesita un tercio de tabla o un cuarto de viga y no tiene calculadora, el
        12 es sencillamente mejor herramienta que el 10.
      </p>
      <p>
        Ese es el argumento que tienen a favor las unidades del cuerpo y que el sistema métrico
        cambió por otro: la facilidad de partir en tercios a cambio de la facilidad de multiplicar
        por diez. El metro ganó porque medir dejó de ser cosa de artesanos y pasó a ser cosa de
        científicos, ingenieros y aduanas. La historia de esa otra mitad está en
        <a href="/origen-del-metro/">el origen del metro</a>.
      </p>

      <h2>El pie es métrico desde 1959</h2>
      <p>
        Aquí está la ironía final. El pie ya no se define con ningún pie: <b>se define en
        metros</b>. El <b>acuerdo internacional de la yarda y la libra</b>, firmado el
        <b>1 de julio de 1959</b> por Estados Unidos, Reino Unido, Canadá, Australia, Nueva Zelanda
        y Sudáfrica, fijó la yarda en 0,9144 metros exactos, y de ahí sale todo lo demás por pura
        aritmética: el pie es un tercio de yarda y la pulgada, un treintaiseisavo.
      </p>
      <p>
        De hecho, la industria se había adelantado casi treinta años: la pulgada de
        <b>25,4 milímetros</b> ya la había adoptado la British Standards Institution en <b>1930</b>
        y la American Standards Association en <b>1933</b>, porque las galgas patrón con las que se
        fabricaban las piezas venían en milímetros y nadie quería dos juegos. El tratado de 1959 no
        inventó el número: legalizó el que ya usaban los talleres.
      </p>
      <p>
        Antes de eso, el pie británico (0,3047997 m) y el estadounidense de topografía
        (0,30480061 m) no medían lo mismo. La diferencia son <b>dos partes por millón</b>: dos
        milímetros por kilómetro, veinte centímetros en cien kilómetros. Irrelevante para una mesa,
        carísimo para un catastro, así que Estados Unidos mantuvo su viejo <i>US survey foot</i>
        seis décadas más y solo lo <b>jubiló el 1 de enero de 2023</b>. Esa fue la última unidad de
        longitud precientífica que le quedaba a Occidente.
      </p>

      <h2>Cuántos metros son X pies</h2>
      <p>
        La tabla de conversión, con el círculo ya dibujado en el mapa para las distancias que se
        pueden ver:
      </p>
      <table class="equiv-table">
        <thead><tr><th>Pies</th><th>En metros</th><th>Qué es</th></tr></thead>
        <tbody>
          <tr><td><a href="${conv}?d=1&u=ft">1 pie</a></td><td>0,3048 m</td><td>30,48 cm; 12 pulgadas</td></tr>
          <tr><td><a href="${conv}?d=3&u=ft">3 pies</a></td><td>0,9144 m</td><td>Una yarda exacta</td></tr>
          <tr><td><a href="${conv}?d=6&u=ft">6 pies</a></td><td>1,8288 m</td><td>La estatura ideal de Vitruvio</td></tr>
          <tr><td><a href="${conv}?d=10&u=ft">10 pies</a></td><td>3,048 m</td><td>La altura de una canasta de baloncesto</td></tr>
          <tr><td><a href="${conv}?d=20&u=ft">20 pies</a></td><td>6,1 m</td><td>Un contenedor: la unidad del tráfico marítimo</td></tr>
          <tr><td><a href="${circle}">1.000 pies</a></td><td>304,8 m</td><td>El círculo del mapa</td></tr>
          <tr><td><a href="${conv}?d=5280&u=ft">5.280 pies</a></td><td>1.609,344 m</td><td><a href="/que-es-una-milla/">Una milla</a></td></tr>
          <tr><td><a href="${conv}?d=29032&u=ft">29.032 pies</a></td><td>8.848,86 m</td><td>El Everest</td></tr>
          <tr><td><a href="${conv}?d=35000&u=ft">35.000 pies</a></td><td>10.668 m</td><td>La altura de crucero de un avión</td></tr>
        </tbody>
      </table>

      <h2>Dónde sigue vivo el pie (también en España)</h2>
      <p>
        España enterró el pie castellano con la <b>Ley de Pesas y Medidas de 1849</b>, y sin
        embargo el pie se sigue usando aquí todos los días, en un sitio muy concreto: <b>el
        aire</b>. La OACI fija las altitudes y los niveles de vuelo <b>en pies</b>, así que un
        piloto español que despega de Barajas asciende a 35.000 pies, no a 10.668 metros. Solo
        China, Mongolia y Corea del Norte se han quedado con los metros; <b>Rusia</b> y varios
        países de la antigua URSS se pasaron a los pies el <b>17 de noviembre de 2011</b>, porque
        tener dos sistemas de altitud en el mismo cielo es, literalmente, peligroso.
      </p>
      <p>
        El pie y la pulgada aguantan también en otros rincones, casi todos por la misma razón —el
        estándar se fijó en inglés y cambiarlo costaría más de lo que arreglaría—:
      </p>
      <ul>
        <li><b>La canasta de baloncesto</b> está a 3,05 m en todo el mundo, incluida la ACB, porque
          son diez pies.</li>
        <li><b>Los contenedores</b> miden 20 o 40 pies, y el tráfico de los puertos se cuenta en
          TEU: unidades equivalentes a veinte pies.</li>
        <li><b>Las pantallas</b>, las ruedas de bici, los discos de vinilo y las tuberías se miden
          en pulgadas hasta en las ferreterías de pueblo.</li>
        <li><b>El tamaño de letra</b> de tu procesador de textos: el punto tipográfico que inventó
          Didot hacia 1783 era 1/72 de pulgada del rey de Francia (0,376 mm), y el punto actual es
          1/72 de pulgada inglesa, 0,3528 mm. Cuando eliges «cuerpo 12» estás midiendo en pies.</li>
        <li><b>Las olas</b>, en el parte de surf, y <b>la profundidad</b>, en muchos ordenadores de
          buceo.</li>
      </ul>

      <h2>El pie contra el metro</h2>
      <p>
        Las dos unidades resumen las dos formas de medir que existen. El pie salió del <b>cuerpo</b>
        y se estabilizó a base de costumbre, decretos, granos de cebada y dieciséis vecinos a la
        salida de misa; nunca fue exacto hasta que alguien lo definió en metros. El metro salió del
        <b>planeta</b>, fue exacto desde el primer día por decreto y su problema fue el
        contrario: medir bien la Tierra costó siete años y salió con
        <a href="/origen-del-metro/">0,2 milímetros de error</a>.
      </p>
      <p>
        Uno se construyó de abajo arriba y el otro de arriba abajo, y por eso hoy conviven mal: el
        pie tiene 12 pulgadas, la <a href="/que-es-una-milla/">milla</a> tiene 5.280 pies y el
        kilómetro tiene 1.000 metros. Solo una de esas tres cifras la eligió alguien pensando en
        que fuera fácil.
      </p>

      <h2>Preguntas frecuentes sobre el pie</h2>
      <dl class="faq">
        <dt>¿Cuánto es un pie en metros?</dt>
        <dd>Un pie son <a href="${conv}?d=1&u=ft">0,3048 metros exactos</a>, es decir 30,48
          centímetros. A la inversa, un metro son 3,281 pies. La cifra es exacta por definición
          desde el acuerdo internacional de la yarda y la libra de 1959.</dd>

        <dt>¿De dónde viene el pie como unidad?</dt>
        <dd>Del pie humano, como el codo, el palmo o el paso. Lo usaron griegos, romanos y todos
          los reinos europeos, pero cada uno con una longitud distinta: entre 250 y 335 milímetros
          según el sitio. El pie romano medía unos 296 mm y el castellano 278,6. El de 304,8 mm que
          usamos hoy es el inglés, congelado en metros en 1959.</dd>

        <dt>¿Por qué un pie tiene doce pulgadas?</dt>
        <dd>Porque los romanos dividieron el pie en doce <i>unciae</i> —de ahí la palabra
          <i>inch</i>— además de en los dieciséis dedos griegos, y esa división es la que se heredó
          en Inglaterra. Doce se divide entre 2, 3, 4 y 6, y diez solo entre 2 y 5: para repartir
          una tabla en tercios sin calculadora, el doce es mejor número.</dd>

        <dt>¿Cuánto mide un pie humano de verdad?</dt>
        <dd>Un 15,3 % de la estatura, de media. Una persona de 1,75 m tiene un pie de unos 26,8
          centímetros, casi cuatro menos que la unidad. Para que tu pie midiera un pie exacto
          tendrías que medir alrededor de 1,99 m.</dd>

        <dt>¿Cuánto son 6 pies en metros?</dt>
        <dd>Seis pies son 1,8288 metros, un metro y 83 centímetros. Es la estatura que Vitruvio
          consideraba perfecta, porque para él el pie era la sexta parte del cuerpo, y es la que
          usan las novelas y las películas cuando dicen que alguien mide «seis pies».</dd>

        <dt>¿Se usó el pie en España?</dt>
        <dd>Sí: el pie castellano o de Burgos medía 0,278635 metros, un tercio de la vara. Se
          dividía en doce pulgadas o dieciséis dedos y veinte mil pies hacían una legua. Desapareció
          con la Ley de Pesas y Medidas del 19 de julio de 1849, que adoptó el sistema métrico.</dd>

        <dt>¿Por qué la aviación mide la altitud en pies?</dt>
        <dd>Porque la aviación civil nació en países anglosajones y la OACI fijó el pie como unidad
          de altitud para que todo el mundo use la misma. Se mantiene por seguridad: mezclar metros
          y pies en el mismo cielo provoca errores de separación entre aviones. China, Mongolia y
          Corea del Norte siguen en metros; Rusia se pasó a los pies en noviembre de 2011.</dd>
      </dl>
      <p>
        ¿Quieres el número y ya? El <a href="${conv}?d=1&u=ft">conversor de distancias</a> pasa pies
        a metros, kilómetros, yardas o millas. ¿Quieres verlo? Escribe una distancia en la
        <a href="/distancias/">herramienta de distancias</a> y se dibuja a escala sobre tu ciudad.
        Y si quieres la historia completa —la milla, el metro, la legua y por qué no nos ponemos de
        acuerdo—, está en <a href="${hub}">las unidades de distancia</a>.
      </p>`;
  return {
    section: 'distancias', lang: 'es', key: 'de-donde-viene-el-pie', ha: 0,
    family: 'distancias', published: '2026-09-24', modified: '2026-10-04',
    slug: 'de-donde-viene-el-pie',
    path: FOOT_ALTERNATES.es, alternates: FOOT_ALTERNATES,
    dist: 304.8, distUnit: 'm',
    presetExtra: ' var PRESET_ZOOM = 15; var PRESET_LAT = 40.4169; var PRESET_LON = -3.7033;',
    title: '¿De dónde viene el pie? Por qué mide 30,48 cm y tiene doce pulgadas | Hectareómetro',
    description: 'Un pie son 0,3048 metros exactos, pero ningún pie humano mide eso: el de un adulto de 1,75 m son 26,8 cm. De los dieciséis hombres a la puerta de la iglesia a los tres granos de cebada de Eduardo II y al tratado de 1959 que definió el pie en metros.',
    h1: '¿De dónde viene el pie?',
    intro,
    question: '¿Cuánto es un pie en metros?',
    answer: 'Un pie son 0,3048 metros exactos, es decir 30,48 centímetros, y un metro son 3,281 pies. La unidad viene del pie humano, pero es un 14 % más larga que el pie de un adulto medio, y su valor exacto lo fijó en metros el acuerdo internacional de la yarda y la libra de 1959.',
    faqs: [
      { q: '¿Cuánto es un pie en metros?', a: 'Un pie son 0,3048 metros exactos, es decir 30,48 centímetros. A la inversa, un metro son 3,281 pies. La cifra es exacta por definición desde el acuerdo internacional de la yarda y la libra de 1959.' },
      { q: '¿De dónde viene el pie como unidad?', a: 'Del pie humano, como el codo, el palmo o el paso. Lo usaron griegos, romanos y todos los reinos europeos, pero cada uno con una longitud distinta: entre 250 y 335 milímetros según el sitio. El pie romano medía unos 296 mm y el castellano 278,6. El de 304,8 mm que usamos hoy es el inglés, congelado en metros en 1959.' },
      { q: '¿Por qué un pie tiene doce pulgadas?', a: 'Porque los romanos dividieron el pie en doce unciae —de ahí la palabra inch— además de en los dieciséis dedos griegos, y esa división es la que se heredó en Inglaterra. Doce se divide entre 2, 3, 4 y 6, y diez solo entre 2 y 5: para repartir una tabla en tercios sin calculadora, el doce es mejor número.' },
      { q: '¿Cuánto mide un pie humano de verdad?', a: 'Un 15,3 % de la estatura, de media. Una persona de 1,75 m tiene un pie de unos 26,8 centímetros, casi cuatro menos que la unidad. Para que tu pie midiera un pie exacto tendrías que medir alrededor de 1,99 m.' },
      { q: '¿Cuánto son 6 pies en metros?', a: 'Seis pies son 1,8288 metros, un metro y 83 centímetros. Es la estatura que Vitruvio consideraba perfecta, porque para él el pie era la sexta parte del cuerpo, y es la que usan las novelas y las películas cuando dicen que alguien mide «seis pies».' },
      { q: '¿Se usó el pie en España?', a: 'Sí: el pie castellano o de Burgos medía 0,278635 metros, un tercio de la vara. Se dividía en doce pulgadas o dieciséis dedos y veinte mil pies hacían una legua. Desapareció con la Ley de Pesas y Medidas del 19 de julio de 1849, que adoptó el sistema métrico.' },
      { q: '¿Por qué la aviación mide la altitud en pies?', a: 'Porque la aviación civil nació en países anglosajones y la OACI fijó el pie como unidad de altitud para que todo el mundo use la misma. Se mantiene por seguridad: mezclar metros y pies en el mismo cielo provoca errores de separación entre aviones. China, Mongolia y Corea del Norte siguen en metros; Rusia se pasó a los pies en noviembre de 2011.' },
    ],
    linkLabel: '¿De dónde viene el pie?',
  };
  }

  // English mirror (universal topic). Preset: a 1,000-foot radius over Charing
  // Cross, the point London measures its road distances from, and the copy
  // leads with feet and inches because that is how the English reader thinks.
  const conv = '/en/kilometers-to-miles/';
  const hub = '/en/distance-units/';
  const circle = '/en/distances/?d=304.8&u=m&lat=51.5074&lon=-0.1277&z=15';
  const intro = `      <p>
        <b>A foot is exactly 0.3048 metres</b>, or 30.48 centimetres. It is named after a body
        part and it <b>matches nobody's body part</b>: the foot of an adult who is
        5 ft 9 in tall measures about 26.8 centimetres. For your foot to be a foot long, you would
        have to be nearly <b>6 ft 6 in</b> tall.
      </p>
      <p>
        The circle on the map has a radius of <b><a href="${circle}">304.8 metres</a></b> — one
        thousand feet exactly — centred on Charing Cross, the point from which every road distance
        to London has been measured for centuries. This article is part of
        <a href="${hub}">the distance units and where they come from</a>; its opposite number is
        <a href="/en/origin-of-the-metre/">the metre</a>, which was built by measuring the planet
        instead of measuring a person. If you only want the number, the
        <a href="${conv}?d=1&u=ft">distance converter</a> turns feet into metres instantly.
      </p>

      <h2>A foot is not a foot</h2>
      <p>
        Start with the strange part. An adult's foot is on average <b>15.3% of their height</b>: a
        person of 175 cm (5 ft 9 in) has a foot about <b>268 millimetres</b> long. The unit is
        304.8. The official foot is therefore about <b>14% longer</b> than the average human foot,
        and that is not an oversight: it is what happens when a unit is inherited for two thousand
        years and everyone who pins it down pins it down slightly in their own favour.
      </p>
      <p>
        There are sensible explanations — it was measured with a shoe on, it was measured on
        somebody important, it was nudged to fit convenient multiples — and none of them is proven.
        What is written down is the ideal. <b>Vitruvius</b>, in book III of <i>De architectura</i>,
        says the foot is <b>one sixth of a person's height</b>, and that a well-proportioned body is
        therefore exactly <b>six feet</b> tall. Six feet is <b>1.8288 metres</b>, which would give
        the Vitruvian man a 30.5 cm foot. The real ratio is closer to one in six and a half: the
        classical canon is, quite literally, a little long in the foot.
      </p>

      <h2>Every kingdom had its own</h2>
      <p>
        While the unit came from the body, no two places could agree. The historical foot ranged
        from <b>250 to 335 millimetres</b> depending on the country, and in many regions two or
        three coexisted depending on whether you were measuring cloth, timber or land.
      </p>
      <table class="equiv-table">
        <thead><tr><th>Foot</th><th>Length</th><th>Where</th></tr></thead>
        <tbody>
          <tr><td>International foot</td><td>304.8 mm</td><td>Today's, since 1959</td></tr>
          <tr><td>Roman <i>pes</i></td><td>~296 mm</td><td>Five feet made a pace; a thousand paces, <a href="/en/what-is-a-mile/">a mile</a></td></tr>
          <tr><td>Greek foot</td><td>~302 mm</td><td>Different in every city (270-350 mm)</td></tr>
          <tr><td>Belgic or North German foot</td><td>335 mm</td><td>Brought to England by the Belgic Celts or the Anglo-Saxons</td></tr>
          <tr><td><i>Pied du roi</i></td><td>324.8 mm</td><td>France, until the Revolution</td></tr>
          <tr><td>Castilian foot</td><td>278.6 mm</td><td>A third of a <i>vara</i>; 20,000 made a league</td></tr>
          <tr><td>US survey foot</td><td>304.80061 mm</td><td>US land surveying until 2023</td></tr>
        </tbody>
      </table>
      <p>
        The spread is the point. An English plan and a French plan of the same building gave
        different numbers even though both said "feet", and the difference between the
        <i>pied du roi</i> and the English foot — two whole centimetres — was enough to start
        arguments about the size of a cargo, a field or a cathedral.
      </p>

      <h2>Sixteen men outside the church</h2>
      <p>
        The best surviving recipe for manufacturing a legal foot dates from <b>1535</b> and was
        written by the German mathematician <b>Jacob Köbel</b>. It goes like this:
      </p>
      <blockquote class="rules-quote" cite="https://en.wikipedia.org/wiki/Foot_(unit)">
        <p>
          Stand at the door of a church on a Sunday and bid 16 men to stop, tall ones and small
          ones, as they happen to pass out when the service is finished; then make them put their
          left feet one behind the other, and the length thus obtained shall be a right and lawful
          rood to measure and survey the land with, and the 16th part of it shall be the right and
          lawful foot.
        </p>
        <footer>— Jacob Köbel, <cite>Geometrei</cite>, 1535</footer>
      </blockquote>
      <p>
        It is a beautiful piece of nonsense and it is also <b>statistics</b>: averaging sixteen
        arbitrary feet cancels out the giant and the dwarf, and the next village repeating the
        procedure will land on a similar number. With no standards, no platinum bars and no
        laboratories, Köbel had found the only honest way to standardise anything using people —
        use a lot of people.
      </p>

      <h2>Three grains of barley</h2>
      <p>
        The other classical method works from the bottom up, through the inch. An English text of
        around <b>1324</b>, attributed to <b>Edward II</b>, defines the inch as <b>three grains of
        barley</b>, "dry and round", laid end to end lengthwise; twelve inches make a foot and
        three feet a yard. The same idea turns up in Castile, where the <i>dedo</i> was defined as
        four barleycorns.
      </p>
      <p>
        And here is the good bit: <b>the barleycorn is still in use</b>. A third of an inch is
        8.47 millimetres, and that is exactly the step between two consecutive UK or US shoe sizes.
        Every time somebody tries a size 9 after a size 8, they are moving up by one medieval grain
        of barley.
      </p>
      <p>
        The words give the origin away too. <b>Inch</b> comes from the Latin <i>uncia</i>, "a
        twelfth part" — the same word that gives us the ounce. The Romance languages went the other
        way and named it after the thumb: French <i>pouce</i>, Spanish <i>pulgada</i>, Italian
        <i>pollice</i>. One language kept the fraction, the others kept the finger.
      </p>

      <h2>Why twelve inches and not ten</h2>
      <p>
        Greeks and Romans divided the foot into <b>16 digits</b>. It was the Romans who later added
        the division into <b>12 unciae</b>, and that is the one that won. It is not an accident or
        stubbornness: <b>12 divides by 2, 3, 4 and 6</b>, while 10 only divides by 2 and 5. For a
        carpenter who needs a third of a board or a quarter of a beam and has no calculator, twelve
        is simply a better tool than ten.
      </p>
      <p>
        That is the one real argument the body units have, and it is the trade the metric system
        refused: the ease of splitting things into thirds in exchange for the ease of multiplying
        by ten. The metre won because measuring stopped being a craftsman's problem and became a
        scientist's, an engineer's and a customs officer's. The other half of that story is in
        <a href="/en/origin-of-the-metre/">the origin of the metre</a>.
      </p>

      <h2>The foot has been metric since 1959</h2>
      <p>
        Here is the final irony. The foot is no longer defined by anybody's foot: <b>it is defined
        in metres</b>. The <b>International Yard and Pound Agreement</b>, signed on <b>1 July
        1959</b> by the United States, the United Kingdom, Canada, Australia, New Zealand and South
        Africa, set the yard at exactly 0.9144 metres, and everything else falls out of that by
        arithmetic: the foot is a third of a yard, the inch a thirty-sixth.
      </p>
      <p>
        Industry had in fact got there almost thirty years earlier. The <b>25.4 mm</b> inch was
        adopted by the British Standards Institution in <b>1930</b> and by the American Standards
        Association in <b>1933</b>, because the gauge blocks that parts were machined against came
        in millimetres and nobody wanted two sets. The 1959 treaty did not invent the number; it
        legalised the one the workshops were already using.
      </p>
      <p>
        Before that, the British foot (0.3047997 m) and the American survey foot (0.30480061 m)
        were not the same length. The difference is <b>two parts per million</b>: two millimetres
        per kilometre, twenty centimetres over a hundred. Irrelevant for a table, expensive for a
        land registry — so the United States kept its old <i>US survey foot</i> for another six
        decades and only <b>retired it on 1 January 2023</b>. That was the last pre-scientific unit
        of length left in the Western world.
      </p>

      <h2>How many metres is X feet</h2>
      <p>
        The conversion table, with the circle already drawn on the map for the distances you can
        actually see:
      </p>
      <table class="equiv-table">
        <thead><tr><th>Feet</th><th>In metres</th><th>What it is</th></tr></thead>
        <tbody>
          <tr><td><a href="${conv}?d=1&u=ft">1 foot</a></td><td>0.3048 m</td><td>30.48 cm; 12 inches</td></tr>
          <tr><td><a href="${conv}?d=3&u=ft">3 feet</a></td><td>0.9144 m</td><td>Exactly one yard</td></tr>
          <tr><td><a href="${conv}?d=6&u=ft">6 feet</a></td><td>1.8288 m</td><td>Vitruvius's ideal height</td></tr>
          <tr><td><a href="${conv}?d=10&u=ft">10 feet</a></td><td>3.048 m</td><td>The height of a basketball hoop</td></tr>
          <tr><td><a href="${conv}?d=20&u=ft">20 feet</a></td><td>6.1 m</td><td>A container: the unit of world shipping</td></tr>
          <tr><td><a href="${circle}">1,000 feet</a></td><td>304.8 m</td><td>The circle on the map</td></tr>
          <tr><td><a href="${conv}?d=5280&u=ft">5,280 feet</a></td><td>1,609.344 m</td><td><a href="/en/what-is-a-mile/">One mile</a></td></tr>
          <tr><td><a href="${conv}?d=29032&u=ft">29,032 feet</a></td><td>8,848.86 m</td><td>Mount Everest</td></tr>
          <tr><td><a href="${conv}?d=35000&u=ft">35,000 feet</a></td><td>10,668 m</td><td>An airliner's cruising altitude</td></tr>
        </tbody>
      </table>

      <h2>Where the foot is still alive</h2>
      <p>
        Even in countries that buried the foot a century and a half ago, it is used every single
        day in one very specific place: <b>the air</b>. ICAO sets altitudes and flight levels
        <b>in feet</b>, so a pilot taking off from Madrid or Frankfurt climbs to 35,000 feet, not
        10,668 metres. Only China, Mongolia and North Korea have stayed on metres; <b>Russia</b>
        and several ex-Soviet states switched to feet above the transition altitude on
        <b>17 November 2011</b>, because running two altitude systems in the same sky is, quite
        literally, dangerous.
      </p>
      <p>
        Feet and inches survive in other corners too, almost always for the same reason — the
        standard was written in English and changing it would cost more than it would fix:
      </p>
      <ul>
        <li><b>The basketball hoop</b> is 3.05 m high everywhere on Earth, because that is ten
          feet.</li>
        <li><b>Shipping containers</b> are 20 or 40 feet long, and world port traffic is counted in
          TEU: twenty-foot equivalent units.</li>
        <li><b>Screens, bicycle wheels, vinyl records and plumbing</b> are sized in inches even in
          countries that have never used an inch for anything else.</li>
        <li><b>Your font size.</b> The typographic point Didot devised around 1783 was 1/72 of a
          French royal inch (0.376 mm); today's desktop-publishing point is 1/72 of an English inch,
          0.3528 mm. When you pick "12 pt" you are measuring in feet.</li>
        <li><b>Wave heights</b> in surf forecasts and <b>depth</b> on many dive computers.</li>
      </ul>

      <h2>The foot versus the metre</h2>
      <p>
        The two units sum up the two ways of measuring anything. The foot came from the <b>body</b>
        and was stabilised by custom, decrees, barleycorns and sixteen neighbours leaving church;
        it was never exact until somebody defined it in metres. The metre came from the
        <b>planet</b>, was exact from day one by decree, and had the opposite problem: measuring
        the Earth properly took seven years and came out
        <a href="/en/origin-of-the-metre/">0.2 millimetres short</a>.
      </p>
      <p>
        One was built from the bottom up and the other from the top down, which is why they still
        sit badly together: a foot has 12 inches, a <a href="/en/what-is-a-mile/">mile</a> has
        5,280 feet, and a kilometre has 1,000 metres. Only one of those three numbers was chosen by
        somebody who wanted it to be easy.
      </p>

      <h2>Frequently asked questions about the foot</h2>
      <dl class="faq">
        <dt>How many metres is a foot?</dt>
        <dd>A foot is <a href="${conv}?d=1&u=ft">exactly 0.3048 metres</a>, or 30.48 centimetres.
          The other way round, a metre is 3.281 feet. The figure is exact by definition, from the
          International Yard and Pound Agreement of 1959.</dd>

        <dt>Where does the foot come from as a unit?</dt>
        <dd>From the human foot, like the cubit, the span and the pace. Greeks, Romans and every
          European kingdom used it, each with a different length: between 250 and 335 millimetres
          depending on the place. The Roman foot was about 296 mm and the Castilian one 278.6. The
          304.8 mm foot we use today is the English one, frozen in metres in 1959.</dd>

        <dt>Why does a foot have twelve inches?</dt>
        <dd>Because the Romans divided the foot into twelve <i>unciae</i> — which is where the word
          inch comes from — as well as into the sixteen Greek digits, and that is the division
          England inherited. Twelve divides by 2, 3, 4 and 6; ten only by 2 and 5. To split a board
          into thirds without a calculator, twelve is the better number.</dd>

        <dt>How long is a real human foot?</dt>
        <dd>About 15.3% of a person's height on average. Someone 5 ft 9 in tall has a foot of about
          26.8 centimetres, nearly four centimetres shorter than the unit. For your foot to measure
          exactly one foot you would have to be around 6 ft 6 in tall.</dd>

        <dt>How many metres is 6 feet?</dt>
        <dd>Six feet is 1.8288 metres, one metre and 83 centimetres. It is the height Vitruvius
          considered perfect, because for him the foot was one sixth of the body, and it is the
          benchmark novels and films reach for when they say somebody is six foot.</dd>

        <dt>Why does aviation measure altitude in feet?</dt>
        <dd>Because civil aviation grew up in English-speaking countries and ICAO settled on the
          foot so that everyone uses the same unit. It stays for safety reasons: mixing metres and
          feet in the same sky causes separation errors between aircraft. China, Mongolia and North
          Korea still use metres; Russia switched to feet in November 2011.</dd>

        <dt>Is the US foot the same as the British foot?</dt>
        <dd>It is now. Until 1959 the British imperial foot was 0.3047997 m and the American survey
          foot 0.30480061 m, a difference of about two parts per million. Both were replaced by the
          international foot of 0.3048 m, although the United States kept the survey foot for land
          surveying until it was retired on 1 January 2023.</dd>
      </dl>
      <p>
        Just want the number? The <a href="${conv}?d=1&u=ft">distance converter</a> turns feet into
        metres, kilometres, yards or miles. Want to see it? Type a distance into the
        <a href="/en/distances/">distances tool</a> and it is drawn to scale over your own city.
        And if you want the whole story — the mile, the metre, the league and why we still cannot
        agree — it is in <a href="${hub}">the distance units</a>.
      </p>`;
  return {
    section: 'distancias', lang: 'en', key: 'de-donde-viene-el-pie', ha: 0,
    family: 'distancias', published: '2026-09-24', modified: '2026-12-02',
    slug: 'where-the-foot-comes-from',
    path: FOOT_ALTERNATES.en, alternates: FOOT_ALTERNATES,
    dist: 304.8, distUnit: 'm',
    presetExtra: ' var PRESET_ZOOM = 15; var PRESET_LAT = 51.5074; var PRESET_LON = -0.1277;',
    title: 'Where does the foot come from? Why it is 12 inches and 0.3048 m | Hectareometer',
    description: 'A foot is exactly 0.3048 metres, but no human foot is: an adult of 5 ft 9 in has a 26.8 cm foot. From the sixteen men outside the church to the three barleycorns of Edward II and the 1959 treaty that defined the foot in metres.',
    h1: 'Where does the foot come from?',
    intro,
    question: 'How many metres is a foot?',
    answer: 'A foot is exactly 0.3048 metres, or 30.48 centimetres, and a metre is 3.281 feet. The unit comes from the human foot, but it is about 14% longer than an average adult foot, and its exact value was fixed in metres by the International Yard and Pound Agreement of 1959.',
    faqs: [
      { q: 'How many metres is a foot?', a: 'A foot is exactly 0.3048 metres, or 30.48 centimetres. The other way round, a metre is 3.281 feet. The figure is exact by definition, from the International Yard and Pound Agreement of 1959.' },
      { q: 'Where does the foot come from as a unit?', a: 'From the human foot, like the cubit, the span and the pace. Greeks, Romans and every European kingdom used it, each with a different length: between 250 and 335 millimetres depending on the place. The Roman foot was about 296 mm and the Castilian one 278.6. The 304.8 mm foot we use today is the English one, frozen in metres in 1959.' },
      { q: 'Why does a foot have twelve inches?', a: 'Because the Romans divided the foot into twelve unciae — which is where the word inch comes from — as well as into the sixteen Greek digits, and that is the division England inherited. Twelve divides by 2, 3, 4 and 6; ten only by 2 and 5. To split a board into thirds without a calculator, twelve is the better number.' },
      { q: 'How long is a real human foot?', a: 'About 15.3% of a person\'s height on average. Someone 5 ft 9 in tall has a foot of about 26.8 centimetres, nearly four centimetres shorter than the unit. For your foot to measure exactly one foot you would have to be around 6 ft 6 in tall.' },
      { q: 'How many metres is 6 feet?', a: 'Six feet is 1.8288 metres, one metre and 83 centimetres. It is the height Vitruvius considered perfect, because for him the foot was one sixth of the body, and it is the benchmark novels and films reach for when they say somebody is six foot.' },
      { q: 'Why does aviation measure altitude in feet?', a: 'Because civil aviation grew up in English-speaking countries and ICAO settled on the foot so that everyone uses the same unit. It stays for safety reasons: mixing metres and feet in the same sky causes separation errors between aircraft. China, Mongolia and North Korea still use metres; Russia switched to feet in November 2011.' },
      { q: 'Is the US foot the same as the British foot?', a: 'It is now. Until 1959 the British imperial foot was 0.3047997 m and the American survey foot 0.30480061 m, a difference of about two parts per million. Both were replaced by the international foot of 0.3048 m, although the United States kept the survey foot for land surveying until it was retired on 1 January 2023.' },
    ],
    linkLabel: 'Where does the foot come from?',
  };
}

// ¿Cuánto es una legua? Spanish-only spoke of /unidades-de-distancia/ (the
// legua is a Hispanic unit, rule of the series). Preset: a 5.5727 km radius
// circle — one legua común — over the kilómetro cero of the Puerta del Sol.
// Data validated 2026-10-22 (web):
// - Legua: from Late Latin leuga, of Celtic origin; "lo que se anda en una
//   hora". Legua legal antigua = 5.000 varas = 15.000 pies castellanos ≈
//   4.179,5 m, abolished by Felipe II in 1568; legua común = 20.000 pies =
//   6.666,66 varas = 5.572,7 m; legua marina of 17,5 al grado (≈ 6,35 km)
//   prescribed for map scales by Felipe V in 1718, replaced by the 20-al-grado
//   one (3 nautical miles, 5.555 m); real orden of Carlos IV of 26-jan-1801
//   fixed the legua at 20.000 pies and unified land and sea.
//   https://es.wikipedia.org/wiki/Legua
// - Gaulish leuga in Roman Gaul = 1,5 Roman miles (≈ 2,2 km); English league
//   = 3 miles (4.828 m); French lieue métrique = 4.000 m (1812-1840), the one
//   Jules Verne uses: Vingt mille lieues sous les mers is the distance
//   travelled (80.000 km), not a depth; the deepest point in the book is four
//   leagues. Argentina fixed its legua at 5.000 m in 1878; Mexico ≈ 4.190 m.
//   https://en.wikipedia.org/wiki/League_(unit)
// - Seven-league boots: Perrault, Le Petit Poucet (1697).
const LEAGUE_PATH = '/cuanto-es-una-legua/';

function leagueArticle() {
  const conv = '/kilometros-a-millas/';
  const hub = '/unidades-de-distancia/';
  const sol = 'lat=40.4169&lon=-3.7033';
  const circle = `/distancias/?d=5.5727&u=km&${sol}&z=12`;
  const intro = `      <p>
        <b>Una legua castellana son 5.572,7 metros</b>, unos 5,6 kilómetros: veinte mil pies
        castellanos. Es la legua «común» que se usó en España desde 1568 hasta el sistema métrico,
        y la que aparece en los caminos, en los pleitos de lindes y en el Quijote. Pero ojo, porque
        es una medida tramposa: la legua nació como <b>lo que se anda en una hora</b>, y cada
        reino, cada siglo y cada oficio tuvo la suya, de los 2,2 a los casi 7 kilómetros.
      </p>
      <p>
        El círculo del mapa tiene <b><a href="${circle}">una legua de radio</a></b> desde el
        kilómetro cero de la Puerta del Sol: su borde norte pasa casi por la plaza de Castilla.
        Este artículo forma parte de <a href="${hub}">las unidades de distancia y de dónde
        vienen</a>; sus parientes más cercanos son <a href="/que-es-una-milla/">la milla</a>
        —la legua común eran cuatro millas castellanas— y <a href="/de-donde-viene-el-pie/">el
        pie</a>, del que estaba hecha. Si solo quieres el número, el
        <a href="${conv}?d=5.5727&u=km">conversor de distancias</a> pasa leguas a millas o a
        lo que haga falta.
      </p>

      <h2>Una hora de camino</h2>
      <p>
        La legua no mide el cuerpo, como el pie o el palmo, sino el <b>tiempo</b>. Es la distancia
        que una persona recorre andando en una hora, y por eso fue la unidad natural de los caminos
        durante siglos: decir que el pueblo de al lado está a dos leguas era decir que llegabas en
        dos horas. La palabra viene del latín tardío <i>leuga</i>, que los romanos tomaron de los
        galos: es una de las pocas unidades europeas de origen <b>celta</b>.
      </p>
      <p>
        Esa definición tiene un problema evidente: no todo el mundo anda igual, ni por el mismo
        terreno. Una persona camina a unos 5 km/h en llano; la legua común de 5,57 km es, por
        tanto, <b>una hora a buen paso</b>, y cuesta arriba o por un camino de herradura se
        quedaba larga. En el campo de México todavía se oye la legua con su sentido original, el
        de una hora de camino, de modo que mide más en el llano que en la sierra.
      </p>

      <h2>Tantas leguas como reinos</h2>
      <p>
        Como cada sitio fijaba su hora de camino, las leguas oficiales van de punta a punta:
      </p>
      <table class="equiv-table">
        <thead><tr><th>Legua</th><th>Cuánto medía</th><th>Dónde y cuándo</th></tr></thead>
        <tbody>
          <tr><td><i>Leuga</i> gala</td><td>~2,2 km</td><td>La Galia romana: milla y media romana</td></tr>
          <tr><td>Legua métrica francesa</td><td>4.000 m</td><td>Francia, 1812-1840; la de Julio Verne</td></tr>
          <tr><td>Legua legal castellana</td><td>~4.180 m</td><td>5.000 varas; la abolió Felipe II en 1568</td></tr>
          <tr><td>Legua mexicana</td><td>~4.190 m</td><td>Nueva España; casi igual que la legua legal</td></tr>
          <tr><td>Legua inglesa</td><td>4.828 m</td><td>Tres millas; casi solo en la literatura</td></tr>
          <tr><td>Legua argentina</td><td>5.000 m</td><td>Redondeada por ley en 1878</td></tr>
          <tr><td>Legua marina de 20 al grado</td><td>5.555 m</td><td>Tres millas náuticas</td></tr>
          <tr><td><b>Legua común castellana</b></td><td><b>5.572,7 m</b></td><td>20.000 pies; España, 1568-1849</td></tr>
          <tr><td>Legua marina de 17,5 al grado</td><td>~6.350 m</td><td>La de las cartas españolas de los siglos XVI-XVIII</td></tr>
        </tbody>
      </table>
      <p>
        Que en España convivieran dos leguas oficiales no era una rareza, era lo normal. La
        <b>legua legal</b> (5.000 varas, unos 4,18 km) era la de los tribunales y los documentos;
        Felipe II la abolió en <b>1568</b> y dejó la <b>legua común</b> de 20.000 pies, aunque la
        vieja siguió viva muchos años en la costumbre. La nueva salía exacta en cualquier unidad
        castellana: 20.000 pies, 6.666 varas y dos tercios o <a href="/que-es-una-milla/">cuatro
        millas castellanas</a> de 1.393 metros.
      </p>

      <h2>La legua del mar</h2>
      <p>
        En el mar la legua se ató pronto a algo más fiable que las piernas: el <b>grado de
        meridiano</b>. Los pilotos españoles de los siglos XVI y XVII contaban <b>17,5 leguas por
        grado</b>, unos 6,35 km cada una, y Felipe V mandó en 1718 usarla en las escalas de los
        mapas. A finales del XVII ya se imponía la de <b>20 leguas al grado</b>: tres
        <a href="/cuanto-es-una-milla-nautica/">millas náuticas</a>, 5.555 metros, casi idéntica
        a la legua común de tierra. Carlos IV terminó de cuadrar las dos con una real orden del
        <b>26 de enero de 1801</b>, que fijó una sola legua de 20.000 pies para el camino y para el
        mar.
      </p>

      <h2>Las botas de siete leguas y las veinte mil leguas de Verne</h2>
      <p>
        La legua sobrevive sobre todo en los libros. Las <b>botas de siete leguas</b> son de
        <i>Pulgarcito</i>, el cuento de Charles Perrault de 1697: con la legua francesa de su
        época, cada zancada del ogro cubría unos 28 kilómetros; con la castellana,
        <a href="/distancias/?d=39&u=km&${sol}&z=9">39 kilómetros</a>, casi lo que hay de Madrid a
        Aranjuez en línea recta, de un solo paso.
      </p>
      <p>
        Y luego está el malentendido más famoso de la literatura de aventuras.
        <i>Veinte mil leguas de viaje submarino</i> (Julio Verne, 1870) <b>no habla de
        profundidad</b>: es la distancia que recorre el Nautilus. Verne usaba la legua métrica de
        4 km, así que el viaje son <b>80.000 kilómetros</b>, dos vueltas al mundo bajo el agua. La
        mayor profundidad que alcanza el submarino en la novela son cuatro leguas, 16 km, que ya
        es bastante: la fosa de las Marianas tiene unos 11.
      </p>

      <h2>Cuántos kilómetros son X leguas</h2>
      <p>
        Con la legua común castellana de 5.572,7 metros, y con el círculo ya dibujado cuando la
        distancia cabe en un mapa:
      </p>
      <table class="equiv-table">
        <thead><tr><th>Leguas</th><th>En kilómetros</th><th>Qué es</th></tr></thead>
        <tbody>
          <tr><td><a href="${circle}">1 legua</a></td><td>5,57 km</td><td>Una hora de camino a buen paso</td></tr>
          <tr><td><a href="/distancias/?d=11.15&u=km&${sol}&z=11">2 leguas</a></td><td>11,1 km</td><td>Una mañana de recados al pueblo de al lado</td></tr>
          <tr><td><a href="/distancias/?d=39&u=km&${sol}&z=9">7 leguas</a></td><td>39 km</td><td>Una zancada de las botas del cuento</td></tr>
          <tr><td><a href="/distancias/?d=55.7&u=km&${sol}&z=9">10 leguas</a></td><td>55,7 km</td><td>Una jornada larga de viaje a pie</td></tr>
          <tr><td><a href="/distancias/?d=557&u=km&${sol}&z=6">100 leguas</a></td><td>557 km</td><td>Algo más que Madrid–Barcelona en línea recta (505 km)</td></tr>
          <tr><td><a href="${conv}?d=80000&u=km">20.000 leguas de Verne</a></td><td>80.000 km</td><td>Con su legua de 4 km: dos vueltas al mundo</td></tr>
        </tbody>
      </table>

      <h2>¿Se sigue usando la legua?</h2>
      <p>
        Oficialmente, no. España adoptó el metro con la <b>Ley de Pesas y Medidas del 19 de julio de
        1849</b>, y con ella desaparecieron la legua, la vara y el pie castellano, aunque la
        implantación real del sistema métrico se arrastró hasta cerca de 1880. Pero la legua dejó
        huella en la toponimia y en el habla: el barrio de La Legua, en Santiago de Chile, está a
        unos seis kilómetros de la plaza de Armas, y «se nota a la legua» sigue significando que
        algo se ve desde muy lejos.
      </p>
      <p>
        En el resto de Hispanoamérica la legua aguantó más y, como en España, cada país la redondeó
        a su manera: Argentina la fijó en <b>5.000 metros</b> en 1878 y en el campo argentino y
        uruguayo todavía se dan distancias en leguas y en cuadras. Si alguien te dice hoy que un
        sitio está a una legua, lo más prudente es entender «una hora andando» y no tomarse los
        5.572,7 metros al pie de la letra.
      </p>

      <h2>Preguntas frecuentes sobre la legua</h2>
      <dl class="faq">
        <dt>¿Cuánto es una legua en kilómetros?</dt>
        <dd>La legua común castellana son <a href="${conv}?d=5.5727&u=km">5,5727 kilómetros</a>
          (5.572,7 metros), es decir, 20.000 pies castellanos. Es la que se usó en España de 1568 a
          1849. Otras leguas medían distinto: la legal castellana unos 4,18 km, la inglesa 4,83 km,
          la francesa métrica 4 km y la argentina 5 km.</dd>

        <dt>¿Por qué se dice que una legua es lo que se anda en una hora?</dt>
        <dd>Porque ese es su origen: la legua medía el tiempo de camino, no el cuerpo. Era la
          distancia que una persona recorría andando en una hora, y por eso variaba de un sitio a
          otro. La legua común castellana, de 5,57 km, corresponde a una hora a buen paso.</dd>

        <dt>¿Cuántos kilómetros son siete leguas?</dt>
        <dd>Con la legua castellana, <a href="/distancias/?d=39&u=km&${sol}&z=9">unos 39
          kilómetros</a>; con la legua francesa de la época de Perrault, que es de donde vienen las
          botas de siete leguas del cuento de Pulgarcito (1697), unos 28.</dd>

        <dt>¿Cuánto son las veinte mil leguas de viaje submarino?</dt>
        <dd>Unos 80.000 kilómetros, porque Julio Verne usaba la legua métrica francesa de 4 km. El
          título se refiere a la distancia que recorre el Nautilus, no a la profundidad: son dos
          vueltas al mundo. La mayor profundidad de la novela son cuatro leguas, unos 16 km.</dd>

        <dt>¿Cuántas millas tiene una legua?</dt>
        <dd>En el sistema castellano, una legua común eran exactamente cuatro millas castellanas de
          1.393 metros. Con las unidades inglesas, una legua son tres millas terrestres (4.828 m), y
          en el mar, tres millas náuticas (5.556 m).</dd>

        <dt>¿Cuándo dejó de usarse la legua en España?</dt>
        <dd>Dejó de ser legal con la Ley de Pesas y Medidas del 19 de julio de 1849, que adoptó el
          sistema métrico, aunque la implantación real se alargó hasta cerca de 1880. Hoy solo
          sobrevive en expresiones como «se nota a la legua» y en algunos topónimos.</dd>
      </dl>
      <p>
        ¿Quieres el número y ya? El <a href="${conv}?d=5.5727&u=km">conversor de distancias</a> pasa
        cualquier distancia a kilómetros, millas o pies. ¿Quieres verla? Escribe una distancia en
        la <a href="/distancias/">herramienta de distancias</a> y se dibuja a escala sobre tu
        ciudad. Y la historia completa —el metro, la milla, el pie y por qué no nos ponemos de
        acuerdo— está en <a href="${hub}">las unidades de distancia</a>.
      </p>`;
  return {
    section: 'distancias', lang: 'es', key: 'cuanto-es-una-legua', ha: 0,
    family: 'distancias', published: '2026-10-04', modified: '2026-10-04',
    slug: 'cuanto-es-una-legua',
    path: LEAGUE_PATH,
    dist: 5.5727, distUnit: 'km',
    presetExtra: ' var PRESET_ZOOM = 12; var PRESET_LAT = 40.4169; var PRESET_LON = -3.7033;',
    title: '¿Cuánto es una legua? 5,57 km, lo que se anda en una hora | Hectareómetro',
    description: 'Una legua castellana son 5.572,7 metros: 20.000 pies, una hora de camino a buen paso. Por qué hubo tantas leguas como reinos, la legua del mar, las botas de siete leguas y las 20.000 leguas de Verne, que son 80.000 km.',
    h1: '¿Cuánto es una legua?',
    intro,
    question: '¿Cuánto es una legua en kilómetros?',
    answer: 'La legua común castellana son 5,5727 kilómetros (5.572,7 metros), es decir, 20.000 pies castellanos. Es la que se usó en España de 1568 a 1849. Otras leguas medían distinto: la legal castellana unos 4,18 km, la inglesa 4,83 km, la francesa métrica 4 km y la argentina 5 km.',
    faqs: [
      { q: '¿Cuánto es una legua en kilómetros?', a: 'La legua común castellana son 5,5727 kilómetros (5.572,7 metros), es decir, 20.000 pies castellanos. Es la que se usó en España de 1568 a 1849. Otras leguas medían distinto: la legal castellana unos 4,18 km, la inglesa 4,83 km, la francesa métrica 4 km y la argentina 5 km.' },
      { q: '¿Por qué se dice que una legua es lo que se anda en una hora?', a: 'Porque ese es su origen: la legua medía el tiempo de camino, no el cuerpo. Era la distancia que una persona recorría andando en una hora, y por eso variaba de un sitio a otro. La legua común castellana, de 5,57 km, corresponde a una hora a buen paso.' },
      { q: '¿Cuántos kilómetros son siete leguas?', a: 'Con la legua castellana, unos 39 kilómetros; con la legua francesa de la época de Perrault, que es de donde vienen las botas de siete leguas del cuento de Pulgarcito (1697), unos 28.' },
      { q: '¿Cuánto son las veinte mil leguas de viaje submarino?', a: 'Unos 80.000 kilómetros, porque Julio Verne usaba la legua métrica francesa de 4 km. El título se refiere a la distancia que recorre el Nautilus, no a la profundidad: son dos vueltas al mundo. La mayor profundidad de la novela son cuatro leguas, unos 16 km.' },
      { q: '¿Cuántas millas tiene una legua?', a: 'En el sistema castellano, una legua común eran exactamente cuatro millas castellanas de 1.393 metros. Con las unidades inglesas, una legua son tres millas terrestres (4.828 m), y en el mar, tres millas náuticas (5.556 m).' },
      { q: '¿Cuándo dejó de usarse la legua en España?', a: 'Dejó de ser legal con la Ley de Pesas y Medidas del 19 de julio de 1849, que adoptó el sistema métrico, aunque la implantación real se alargó hasta cerca de 1880. Hoy solo sobrevive en expresiones como «se nota a la legua» y en algunos topónimos.' },
    ],
    linkLabel: '¿Cuánto es una legua?',
  };
}

const DIST_ARTICLES = [
  distanceUnitsArticle('es'), distanceUnitsArticle('en'),
  leagueArticle(),
  footArticle('es'), footArticle('en'),
  metreArticle('es'), metreArticle('en'),
  mileArticle('es'), mileArticle('en'),
  tenThousandStepsArticle('es'), tenThousandStepsArticle('en'),
  nauticalMileArticle('es'), nauticalMileArticle('en'),
  marathonArticle('es'), marathonArticle('en'),
  horizonArticle('es'), horizonArticle('en'),
];

// ---- money articles ---------------------------------------------------------
//
// Rendered with TEMPLATE_DINERO (the money tool on top, preset to `m`).
// Sources, validated 2026-10-13:
// - UK switch to the short scale: written answer by Harold Wilson, 20-dec-1974
//   ("The word 'billion' is now used internationally to mean 1,000 million")
//   https://commonslibrary.parliament.uk/research-briefings/sn04440/
// - 9th CGPM (1948) recommended the long scale; France made it official by
//   décret 61-501 of 3-may-1961. https://www.bipm.org/en/committees/cg/cgpm/cgpm-resolutions
// - Nicolas Chuquet, Triparty en la science des nombres (1484, printed by
//   Estienne de la Roche in 1520): byllion, tryllion… as powers of a million;
//   Jacques Peletier du Mans spread "milliard" (1549). https://en.wikipedia.org/wiki/Nicolas_Chuquet
// - RAE: "millardo" admitted in 1995; the DPD advises against billón = 10⁹
//   except in US Spanish. https://www.rae.es/dpd/millardo · https://www.rae.es/dpd/billón
// - Spain GDP 2025: 1.690.012 M€ (INE, Contabilidad Nacional Anual, avance).
//   https://www.ine.es/dyngs/Prensa/CNA2025.htm
// - Spain public debt, June 2026: 1,76 billones € (Banco de España).
//   https://es.euronews.com/2026/04/22/deuda-publica-espanola-alcanza-maximos-historicos-febrero-con-172-billones-de-euros
// - US GDP 2025: $30.762 trillion (BEA). https://www.bea.gov/news/2026/gdp-third-estimate-industries-corporate-profits-state-gdp-and-state-personal-income-4th
// - US public debt, 8-oct-2026: $40.3 trillion (Treasury, Debt to the Penny).
//   https://www.indexbox.io/blog/us-public-debt-outstanding-hits-record-403-trillion-on-october-8-2026/
const BILLION_ALTERNATES = {
  es: '/cuanto-es-un-billon/',
  en: '/en/how-much-is-a-billion/',
};

function billionArticle(lang) {
  const es = lang === 'es';
  const eur = moneyData.MONEY_CURRENCIES.eur;
  const usd = moneyData.MONEY_CURRENCIES.usd;
  const lifeEur = eur.avgWage * moneyData.WORKING_LIFE_YEARS; // 1,18 M€
  const lifeUsd = usd.avgWage * moneyData.WORKING_LIFE_YEARS; // $2,79 M
  const spainYear = eur.time[eur.time.length - 1].value; // a year of all Spain's wages
  const usYear = usd.time[usd.time.length - 1].value;
  const livesBnEur = Math.round(1e9 / lifeEur); // 846
  const livesTnEur = Math.round(1e12 / lifeEur / 1000) * 1000; // 846.000
  const yearsTnSpain = 1e12 / spainYear; // 1,49
  const livesBnUsd = Math.round(1e9 / lifeUsd); // 358
  const livesTnUsd = Math.round(1e12 / lifeUsd / 1000) * 1000; // 358.000
  const daysTnUs = Math.round(1e12 / usYear * 365); // 32
  const secYear = 31556952;
  const daysMillionSec = 1e6 / 86400; // 11,6
  const yearsBillionSec = 1e9 / secYear; // 31,7
  const yearsTrillionSec = Math.round(1e12 / secYear / 100) * 100; // 31.700
  const n0 = v => fmt(v, 0, lang);
  const n1 = v => fmt(v, 1, lang);
  const published = '2026-10-14';

  if (es) {
    const intro = `      <p>
        <b>Un billón son un millón de millones</b>: 1.000.000.000.000, un 1 seguido de doce ceros.
        Esa es la respuesta en español y en casi toda Europa. El problema es que en inglés
        <i>billion</i> significa <b>mil millones</b> (1.000.000.000, nueve ceros), mil veces menos, y
        que nuestro billón se dice allí <i>trillion</i>. Las dos palabras se parecen tanto que los
        traductores, los titulares y hasta los informes oficiales se equivocan a diario, y cada
        error es de un factor mil. La herramienta de arriba muestra
        <a href="/mil-millones-de-euros/">mil millones de euros</a> en tiempo de trabajo; cámbiala a
        <a href="/un-billon-de-euros/">un billón</a> para ver la diferencia.
      </p>

      <h2>Las dos escalas, en una tabla</h2>
      <p>
        El español usa la <b>escala larga</b>: cada nombre nuevo multiplica por un millón (un billón
        es un millón de millones, un trillón un millón de billones). El inglés de Estados Unidos y
        del Reino Unido usa la <b>escala corta</b>: cada nombre multiplica por mil. A partir de los
        nueve ceros, las mismas palabras significan cosas distintas.
      </p>
      <table class="equiv-table equiv-table-wide">
        <thead><tr><th>Número</th><th>En español (escala larga)</th><th>En inglés (escala corta)</th></tr></thead>
        <tbody>
          <tr><td>1.000.000 (10⁶)</td><td>un millón</td><td><i>one million</i></td></tr>
          <tr><td>1.000.000.000 (10⁹)</td><td><b>mil millones</b> (o un millardo)</td><td><b><i>one billion</i></b></td></tr>
          <tr><td>1.000.000.000.000 (10¹²)</td><td><b>un billón</b></td><td><b><i>one trillion</i></b></td></tr>
          <tr><td>10¹⁵</td><td>mil billones</td><td><i>one quadrillion</i></td></tr>
          <tr><td>10¹⁸</td><td>un trillón</td><td><i>one quintillion</i></td></tr>
        </tbody>
      </table>
      <p>
        La regla práctica para traducir: <b><i>billion</i> = mil millones</b>, <b><i>trillion</i> =
        billón</b>, y nuestro <b>trillón</b> no tiene equivalente de uso corriente en inglés
        (sería <i>quintillion</i>). Si en una noticia en español lees «un billón de dólares» y la
        fuente es estadounidense, lo más probable es que fueran mil millones.
      </p>

      <h2>Cuánto es de verdad un billón</h2>
      <p>
        Las palabras no ayudan a imaginarlo, así que mejor contarlo. En segundos: un millón de
        segundos son <b>${n1(daysMillionSec)} días</b>; mil millones de segundos son
        <b>${n1(yearsBillionSec)} años</b>, una vida laboral casi entera; un billón de segundos son
        <b>${n0(yearsTrillionSec)} años</b>, más o menos lo que hace que el ser humano pintaba en
        las cuevas de Altamira. Entre el <i>billion</i> inglés y el billón español hay la misma
        distancia que entre una carrera profesional y toda la historia del arte.
      </p>
      <p>
        En dinero, con las cifras de la <a href="/dinero/">herramienta de dinero</a>:
        <b><a href="/mil-millones-de-euros/">mil millones de euros</a></b> (un <i>billion</i>) son
        ${n0(livesBnEur)} vidas laborales enteras cobrando el salario medio español
        (${moneyLib.moneyText(Math.round(eur.avgWage), 'eur', 'es')} al año durante 40 años); <b><a
        href="/un-billon-de-euros/">un billón de euros</a></b> son ${n0(livesTnEur)} vidas laborales,
        o <b>${n1(yearsTnSpain)} años de los sueldos de toda España</b>, los 22,8 millones de
        ocupados juntos. Un <i>billion</i> lo gana un país en medio día de trabajo; un billón le
        cuesta año y medio.
      </p>
      <p>
        Las cifras grandes de la actualidad son casi todas billones de los nuestros: el PIB de
        España fue en 2025 de <b>1.690.012 millones de euros</b>, es decir, <b>1,69 billones</b>
        (INE); la deuda pública superaba en junio de 2026 los <b>1,76 billones</b> (Banco de
        España). En inglés esas dos cifras se escriben <i>1.69 trillion</i> y <i>1.76 trillion</i>.
        Y al revés: el PIB de Estados Unidos de 2025, <i>$30.76 trillion</i>, son
        <b>30,76 billones de dólares</b>, y su deuda federal, que pasó de <i>$40 trillion</i> en
        agosto de 2026, son <b>40,3 billones</b>. No cuarenta mil millones: cuarenta billones.
      </p>

      <h2>De dónde viene el lío: un matemático de Lyon en 1484</h2>
      <p>
        Las palabras las inventó <b>Nicolas Chuquet</b>, un médico y matemático francés que en
        1484 escribió el <i>Triparty en la science des nombres</i> y necesitaba nombres para los
        números enormes. Agrupó las cifras de seis en seis y creó la serie <i>byllion, tryllion,
        quadrillion, quyllion…</i>: un billón era un millón de millones, un trillón un millón de
        billones. El manuscrito no se publicó en vida de Chuquet; sus nombres salieron a imprenta en
        1520 en un libro de Estienne de la Roche, y en 1549 Jacques Peletier du Mans difundió
        <i>milliard</i> para los mil millones. Esa es la escala larga, la que seguimos usando.
      </p>
      <p>
        La escala corta nació también en Francia, en el siglo XVII, cuando algunos aritméticos
        empezaron a agrupar las cifras de tres en tres y a dar un nombre nuevo a cada grupo:
        <i>billion</i> pasó a ser mil millones. Estados Unidos heredó esa costumbre de los franceses
        en el siglo XIX, y Francia, en un giro completo, volvió a la escala larga: la Conferencia
        General de Pesas y Medidas la recomendó en 1948 y el Gobierno francés la hizo oficial por
        decreto el 3 de mayo de 1961. El Reino Unido aguantó con la escala larga (allí <i>billion</i>
        fue un millón de millones durante dos siglos) hasta el <b>20 de diciembre de 1974</b>, cuando
        el primer ministro Harold Wilson contestó por escrito en la Cámara de los Comunes que el
        Gobierno usaría <i>billion</i> solo como mil millones, «porque es como se usa
        internacionalmente y sería confuso que los ministros británicos lo emplearan en otro
        sentido». Desde entonces el inglés es de escala corta en todas partes.
      </p>

      <h2>Quién usa cada escala</h2>
      <ul class="examples-list">
        <li><b>Escala larga (billón = 10¹²)</b>: España y la mayor parte de Hispanoamérica, Francia,
          Alemania, Italia, Portugal, Países Bajos, los países nórdicos y, en general, la Europa
          continental.</li>
        <li><b>Escala corta (billion = 10⁹)</b>: Estados Unidos, Reino Unido desde 1974, Irlanda,
          Canadá anglófono, Australia, Nueva Zelanda y Brasil, donde el portugués usa <i>bilhão</i>
          para mil millones aunque el de Portugal use <i>bilião</i> para un millón de millones.</li>
        <li><b>Zona gris</b>: el español de Estados Unidos y Puerto Rico. Por contacto con el inglés,
          allí «billón» se usa a menudo como mil millones, y el <i>Diccionario panhispánico de dudas</i>
          lo admite solo para ese ámbito; en el resto del mundo hispanohablante lo desaconseja.</li>
      </ul>

      <h2>Millardo: la palabra que la RAE inventó para esto</h2>
      <p>
        En 1995 la Real Academia Española admitió <b>millardo</b>, adaptación del francés
        <i>milliard</i>, precisamente para que nadie tradujera <i>billion</i> como «billón»: un
        millardo son mil millones, sin ambigüedad. La palabra existe, es correcta y casi nadie la
        usa; en el uso real «mil millones» sigue siendo más natural, y el propio Diccionario
        panhispánico de dudas lo reconoce. FundéuRAE repite la advertencia cada pocos meses: «el
        <i>billion</i> inglés no equivale al billón español».
      </p>
      <p>
        Tres consejos para no equivocarse al leer o escribir: si la fuente es anglosajona, cada
        <i>billion</i> son mil millones y cada <i>trillion</i> un billón; desconfía de la
        abreviatura «B» o «bn» (en inglés siempre es 10⁹; en español no significa nada fijo), y
        cuando la cifra importe, escríbela con todos sus ceros o en millones: «1.690.000 millones»
        no admite dos lecturas, «1,69 billones» sí.
      </p>

      <h2>Preguntas frecuentes</h2>
      <dl class="faq">
        <dt>¿Cuánto es un billón?</dt>
        <dd>En español, un billón es un millón de millones: 1.000.000.000.000, un 1 seguido de doce
          ceros (10¹²). Es la escala larga, la de casi toda Europa. En inglés <i>billion</i> son
          mil millones (10⁹), mil veces menos.</dd>

        <dt>¿Cuántos ceros tiene un billón?</dt>
        <dd>Doce. Un millón tiene seis, mil millones nueve y un billón doce. El <i>billion</i>
          inglés tiene nueve ceros, como nuestros mil millones.</dd>

        <dt>¿Cómo se dice <i>billion</i> en español?</dt>
        <dd>Mil millones, o millardo. Nunca «billón», que es mil veces más. Y <i>trillion</i> se
          traduce como billón.</dd>

        <dt>¿Qué es un millardo?</dt>
        <dd>Mil millones (10⁹). La RAE lo admitió en 1995, adaptado del francés <i>milliard</i>,
          para evitar que <i>billion</i> se tradujera como billón. Es correcto pero poco usado:
          «mil millones» es más natural.</dd>

        <dt>¿Cuánto es un trillón?</dt>
        <dd>En español, un millón de billones: 10¹⁸, un 1 con dieciocho ceros. El <i>trillion</i>
          inglés es 10¹², es decir, nuestro billón. El trillón español equivale al
          <i>quintillion</i> inglés.</dd>
      </dl>
      <p>
        ¿Quieres hacerte a la idea de otras cantidades? Mira
        <a href="/un-millon-de-euros/">un millón de euros</a>,
        <a href="/cien-millones-de-euros/">cien millones</a>,
        <a href="/mil-millones-de-euros/">mil millones</a> o
        <a href="/un-billon-de-euros/">un billón de euros</a> en tiempo de trabajo con la
        <a href="/dinero/">herramienta de dinero</a>. Y si lo tuyo son las superficies, los litros o
        los pesos, tienes el <a href="/">Hectareómetro</a>, la
        <a href="/litros/">herramienta de litros</a> y la <a href="/kilos/">de kilos</a>.
      </p>`;
    return {
      section: 'dinero', lang: 'es', key: 'billon', m: 1e9,
      family: 'dinero', published, modified: published,
      slug: 'cuanto-es-un-billon',
      path: BILLION_ALTERNATES.es, alternates: BILLION_ALTERNATES,
      title: '¿Cuánto es un billón? Billón español vs billion inglés | Hectareómetro',
      description: 'Un billón son un millón de millones (12 ceros); el billion inglés son mil millones (9 ceros), mil veces menos. La tabla de las dos escalas, de dónde viene el lío (Chuquet, 1484) y cómo traducir sin equivocarse.',
      h1: '¿Cuánto es un billón? El billón español y el billion inglés',
      intro,
      question: '¿Cuánto es un billón?',
      answer: 'En español, un billón es un millón de millones: 1.000.000.000.000, un 1 seguido de doce ceros (10¹²). Es la escala larga, la de casi toda Europa. En inglés billion son mil millones (10⁹), mil veces menos.',
      faqs: [
        { q: '¿Cuánto es un billón?', a: 'En español, un billón es un millón de millones: 1.000.000.000.000, un 1 seguido de doce ceros (10¹²). Es la escala larga, la de casi toda Europa. En inglés billion son mil millones (10⁹), mil veces menos.' },
        { q: '¿Cuántos ceros tiene un billón?', a: 'Doce. Un millón tiene seis, mil millones nueve y un billón doce. El billion inglés tiene nueve ceros, como nuestros mil millones.' },
        { q: '¿Cómo se dice billion en español?', a: 'Mil millones, o millardo. Nunca «billón», que es mil veces más. Y trillion se traduce como billón.' },
        { q: '¿Qué es un millardo?', a: 'Mil millones (10⁹). La RAE lo admitió en 1995, adaptado del francés milliard, para evitar que billion se tradujera como billón. Es correcto pero poco usado: «mil millones» es más natural.' },
        { q: '¿Cuánto es un trillón?', a: 'En español, un millón de billones: 10¹⁸, un 1 con dieciocho ceros. El trillion inglés es 10¹², es decir, nuestro billón. El trillón español equivale al quintillion inglés.' },
      ],
      linkLabel: '¿Cuánto es un billón?',
    };
  }

  const intro = `      <p>
        <b>A billion is a thousand million</b>: 1,000,000,000, a 1 followed by nine zeros. That is
        what the word means in English everywhere today. But cross into Spanish, French, German or
        Portuguese and the same-looking word (<i>billón</i>, <i>billion</i>, <i>Billion</i>,
        <i>bilião</i>) means <b>a million million</b>, 1,000,000,000,000: a thousand times more.
        Their "billion" is our trillion. The two words look so alike that translations, headlines
        and official reports get it wrong every day, and every mistake is off by a factor of a
        thousand. The tool above shows <a href="/en/one-billion-dollars/">one billion dollars</a>
        in working time; switch it to <a href="/en/one-trillion-dollars/">a trillion</a> to see
        the gap.
      </p>

      <h2>The two scales, in one table</h2>
      <p>
        English uses the <b>short scale</b>: every new name is a thousand times the previous one
        (a billion is a thousand million, a trillion a thousand billion). Spanish and most of
        continental Europe use the <b>long scale</b>: every new name is a <i>million</i> times the
        previous one (a <i>billón</i> is a million million, a <i>trillón</i> a million
        <i>billones</i>). From nine zeros up, the same words mean different numbers.
      </p>
      <table class="equiv-table equiv-table-wide">
        <thead><tr><th>Number</th><th>In English (short scale)</th><th>In Spanish (long scale)</th></tr></thead>
        <tbody>
          <tr><td>1,000,000 (10⁶)</td><td>one million</td><td><i>un millón</i></td></tr>
          <tr><td>1,000,000,000 (10⁹)</td><td><b>one billion</b></td><td><b><i>mil millones</i></b> (or <i>un millardo</i>)</td></tr>
          <tr><td>1,000,000,000,000 (10¹²)</td><td><b>one trillion</b></td><td><b><i>un billón</i></b></td></tr>
          <tr><td>10¹⁵</td><td>one quadrillion</td><td><i>mil billones</i></td></tr>
          <tr><td>10¹⁸</td><td>one quintillion</td><td><i>un trillón</i></td></tr>
        </tbody>
      </table>
      <p>
        The practical rule: <b>Spanish <i>billón</i> = English trillion</b>, <b>English billion =
        <i>mil millones</i></b>, and a Spanish <i>trillón</i> is a quintillion. If a Spanish or
        French source says "un billón de dólares", it almost certainly means a trillion.
      </p>

      <h2>How big a billion and a trillion really are</h2>
      <p>
        The words do not help, so count instead. In seconds: a million seconds is
        <b>${n1(daysMillionSec)} days</b>; a billion seconds is <b>${n1(yearsBillionSec)} years</b>,
        nearly a whole working life; a trillion seconds is <b>${n0(yearsTrillionSec)} years</b>,
        roughly the time since humans painted the caves of Lascaux and Altamira. The gap between
        an English billion and a Spanish <i>billón</i> is the gap between a career and the whole
        history of art.
      </p>
      <p>
        In money, with the figures of the <a href="/en/money/">money tool</a>:
        <b><a href="/en/one-billion-dollars/">one billion dollars</a></b> is ${n0(livesBnUsd)} whole
        working lives on the US average wage (${moneyLib.moneyText(Math.round(usd.avgWage), 'usd', 'en')}
        a year for 40 years); <b><a href="/en/one-trillion-dollars/">one trillion dollars</a></b> is
        ${n0(livesTnUsd)} working lives, or <b>${n0(daysTnUs)} days of wages for every worker in
        the United States</b>. A billion is what a country earns in a few hours; a trillion takes
        it a month.
      </p>
      <p>
        The big numbers in the news are mostly trillions: US GDP was <b>$30.76 trillion</b> in 2025
        (BEA) and the federal debt passed <b>$40 trillion</b> in August 2026, reaching $40.3
        trillion in October (Treasury). A Spanish newspaper writes those as <i>30,76 billones</i>
        and <i>40,3 billones de dólares</i>. The other way round: Spain's GDP in 2025 was
        €1,690,012 million, which Spanish sources call <i>1,69 billones de euros</i> and English
        ones <b>€1.69 trillion</b>; its public debt, <i>1,76 billones</i> in June 2026, is
        €1.76 trillion. Not 1.76 billion: a thousand times that.
      </p>

      <h2>Where the mess comes from: a mathematician in Lyon, 1484</h2>
      <p>
        The words were coined by <b>Nicolas Chuquet</b>, a French physician and mathematician who
        wrote the <i>Triparty en la science des nombres</i> in 1484 and needed names for huge
        numbers. He grouped digits in sixes and invented the series <i>byllion, tryllion,
        quadrillion, quyllion…</i>: a byllion was a million million, a tryllion a million byllion.
        His manuscript went unpublished in his lifetime; the names first appeared in print in 1520
        in a book by Estienne de la Roche, and in 1549 Jacques Peletier du Mans popularised
        <i>milliard</i> for a thousand million. That is the long scale, the one Spanish still uses.
      </p>
      <p>
        The short scale was born in France too, in the seventeenth century, when some
        arithmeticians began grouping digits in threes and giving each group a new name:
        <i>billion</i> became a thousand million. The United States inherited that habit from the
        French in the nineteenth century, and France then turned around completely: the General
        Conference on Weights and Measures recommended the long scale in 1948 and the French
        government made it official by decree on 3 May 1961. Britain held on to the long scale (a
        British billion was a million million for two centuries) until <b>20 December 1974</b>,
        when Prime Minister Harold Wilson answered in writing in the House of Commons that the
        government would use <i>billion</i> only to mean a thousand million, because "it is now
        used internationally to mean 1,000 million and it would be confusing if British Ministers
        were to use it in any other sense". Since then English is short scale everywhere.
      </p>

      <h2>Who uses which scale</h2>
      <ul class="examples-list">
        <li><b>Short scale (billion = 10⁹)</b>: the United States, the United Kingdom since 1974,
          Ireland, English-speaking Canada, Australia, New Zealand, and Brazil, where Portuguese
          uses <i>bilhão</i> for a thousand million even though Portugal's <i>bilião</i> is a
          million million.</li>
        <li><b>Long scale (billón = 10¹²)</b>: Spain and most of Latin America, France, Germany,
          Italy, Portugal, the Netherlands, the Nordic countries and continental Europe in
          general.</li>
        <li><b>Grey zone</b>: Spanish as spoken in the United States and Puerto Rico. Through
          contact with English, <i>billón</i> is often used there to mean a thousand million; the
          Spanish academies' usage dictionary accepts it only in that context and advises against
          it everywhere else.</li>
      </ul>

      <h2>Millardo: the word Spanish invented to fix this</h2>
      <p>
        In 1995 the Royal Spanish Academy admitted <b>millardo</b>, adapted from the French
        <i>milliard</i>, precisely so that nobody would translate <i>billion</i> as
        <i>billón</i>: a <i>millardo</i> is a thousand million, unambiguously. The word exists, it
        is correct, and almost nobody uses it; in practice <i>mil millones</i> ("a thousand
        million") remains the natural phrase, as the academies themselves acknowledge. Their
        language watchdog, FundéuRAE, repeats the warning every few months: the English
        <i>billion</i> is not the Spanish <i>billón</i>.
      </p>
      <p>
        Three tips for reading or writing across the two languages: if the source is Spanish,
        French or German, every <i>billón</i> is a trillion; be wary of the abbreviations "B" and
        "bn", which mean 10⁹ in English and nothing fixed in Spanish; and when the figure matters,
        write it out in full or in millions. "1,690,000 million" has one reading; "1.69 billion"
        depends on who is talking.
      </p>

      <h2>Frequently asked questions</h2>
      <dl class="faq">
        <dt>How much is a billion?</dt>
        <dd>In English, a billion is a thousand million: 1,000,000,000, a 1 followed by nine zeros
          (10⁹). In Spanish and most of continental Europe the look-alike word <i>billón</i> means
          a million million (10¹²): our trillion.</dd>

        <dt>How many zeros are in a billion?</dt>
        <dd>Nine in English (1,000,000,000). A Spanish <i>billón</i> has twelve, the same as an
          English trillion.</dd>

        <dt>What is a billion in Spanish?</dt>
        <dd><i>Mil millones</i> ("a thousand million"), or <i>un millardo</i>. Never <i>billón</i>,
          which is a thousand times bigger. And trillion translates as <i>billón</i>.</dd>

        <dt>Did Britain ever use the long scale?</dt>
        <dd>Yes. A British billion was a million million until 1974, when Harold Wilson's
          government adopted the thousand-million meaning already used in the United States and
          internationally.</dd>

        <dt>How much is a trillion?</dt>
        <dd>A thousand billion: 10¹², a 1 with twelve zeros. In Spanish that number is called
          <i>un billón</i>; the Spanish <i>trillón</i> is 10¹⁸, our quintillion.</dd>
      </dl>
      <p>
        Want a feel for other amounts? See <a href="/en/one-million-dollars/">one million dollars</a>,
        <a href="/en/100-million-dollars/">100 million</a>,
        <a href="/en/one-billion-dollars/">one billion</a> or
        <a href="/en/one-trillion-dollars/">one trillion dollars</a> in working time with the
        <a href="/en/money/">money tool</a>. And for areas, water and weights there is the
        <a href="/en/">Hectareometer</a>, the <a href="/en/liters/">liters tool</a> and the
        <a href="/en/kilos/">kilos tool</a>.
      </p>`;
  return {
    section: 'dinero', lang: 'en', key: 'billon', m: 1e9,
    family: 'dinero', published, modified: published,
    slug: 'en/how-much-is-a-billion',
    path: BILLION_ALTERNATES.en, alternates: BILLION_ALTERNATES,
    title: 'How much is a billion? Billion vs trillion, and the Spanish billón | Hectareometer',
    description: 'A billion is a thousand million (9 zeros); the Spanish billón is a million million (12 zeros), our trillion. The two scales in one table, where the mess comes from (Chuquet, 1484) and how to translate without slipping a factor of a thousand.',
    h1: 'How much is a billion? And why a Spanish billón is a trillion',
    intro,
    question: 'How much is a billion?',
    answer: 'In English, a billion is a thousand million: 1,000,000,000, a 1 followed by nine zeros (10⁹). In Spanish and most of continental Europe the look-alike word billón means a million million (10¹²): our trillion.',
    faqs: [
      { q: 'How much is a billion?', a: 'In English, a billion is a thousand million: 1,000,000,000, a 1 followed by nine zeros (10⁹). In Spanish and most of continental Europe the look-alike word billón means a million million (10¹²): our trillion.' },
      { q: 'How many zeros are in a billion?', a: 'Nine in English (1,000,000,000). A Spanish billón has twelve, the same as an English trillion.' },
      { q: 'What is a billion in Spanish?', a: 'Mil millones ("a thousand million"), or un millardo. Never billón, which is a thousand times bigger. And trillion translates as billón.' },
      { q: 'Did Britain ever use the long scale?', a: 'Yes. A British billion was a million million until 1974, when Harold Wilson\'s government adopted the thousand-million meaning already used in the United States and internationally.' },
      { q: 'How much is a trillion?', a: 'A thousand billion: 10¹², a 1 with twelve zeros. In Spanish that number is called un billón; the Spanish trillón is 10¹⁸, our quintillion.' },
    ],
    linkLabel: 'How much is a billion?',
  };
}

const MONEY_ARTICLES = [billionArticle('es'), billionArticle('en')];


// Every editorial article, whatever its family: the single source for the
// /articulos/ hub, the article cards and the sitemap. Add new article lists
// here and they show up everywhere at once.
function allArticles() {
  return [...ARTICLES, ...LITER_ARTICLES, ...DIST_ARTICLES, ...MONEY_ARTICLES];
}

// Newest-first, so every listing (the hub, the article cards, the JSON-LD
// ItemList) shows the most recent articles first.
function articlesForLang(lang) {
  return byNewest(allArticles().filter(a => a.lang === lang));
}

// ---- kilos landing pages ---------------------------------------------------

function kiloSlugFor(lang, k) {
  return `${k}-kilos`;
}

function kiloPathFor(lang, k) {
  const prefix = lang === 'es' ? '' : '/en';
  return `${prefix}/${kiloSlugFor(lang, k)}/`;
}

function kiloFullUrl(lang, k) {
  return BASE_URL + kiloPathFor(lang, k);
}

function buildKiloHreflang(k) {
  const lines = LANGS.map(lg => `<link rel="alternate" hreflang="${lg}" href="${kiloFullUrl(lg, k)}">`);
  lines.push(`<link rel="alternate" hreflang="x-default" href="${kiloFullUrl('es', k)}">`);
  return lines.join('\n');
}

function buildKiloLangSwitch(lang, k) {
  const other = lang === 'es' ? 'en' : 'es';
  return `<a href="${kiloPathFor(other, k)}" hreflang="${other}">${UI[lang].switchLabel}</a>`;
}

function relatedKiloLinks(lang, currentK) {
  const links = KILO_QUANTITIES.filter(k => k !== currentK)
    .map(k => `        <li><a href="${kiloPathFor(lang, k)}">${escapeHtml(kiloPage(lang, k).linkLabel)}</a></li>`);
  const toolLabel = lang === 'es' ? 'La herramienta de kilos' : 'The kilos tool';
  links.push(`        <li><a href="${kilosPath(lang)}">${toolLabel}</a></li>`);
  return links.join('\n');
}

// In Spanish, an exact million takes "de": "1.000.000 de kilos".
function kiloNoun(lang, k) {
  const n = fmt(k, 0, lang);
  if (lang === 'es') {
    return k >= 1000000 && k % 1000000 === 0 ? `${n} de kilos` : `${n} kilos`;
  }
  return `${n} kilos`;
}

function kiloPage(lang, k) {
  const unit = kilosLib.pickKiloUnit(k);
  const picto = kilosLib.buildKiloPictogram(k, unit, lang);
  const phraseHtml = kilosLib.buildKiloPhrase(k, unit.id, lang);
  const phrasePlain = phraseHtml.replace(/<[^>]+>/g, '').replace(/^≈ /, '');
  const countPlain = picto.countText.replace(/^≈ /, '');
  const noun = kiloNoun(lang, k);
  const lb = k / kilosData.POUND_KG;
  const lbText = fmt(Math.round(lb), 0, lang);
  const t = k / 1000;
  const tText = fmt(t, t < 10 ? 1 : 0, lang);

  if (lang === 'es') {
    // "¿Cuánto ES 1.000.000 de kilos?" but "¿Cuánto SON 500 kilos?".
    const verb = k >= 1000000 && k % 1000000 === 0 ? 'es' : 'son';
    const title = `¿Cuánto ${verb} ${noun}? Visualízalo con iconos | Hectareómetro`;
    const h1 = `¿Cuánto ${verb} ${noun}?`;
    const phraseTail = phrasePlain ? `: ${phrasePlain}` : '';
    const description = `¿Cuánto ${verb} ${noun}? Aproximadamente ${countPlain}${phraseTail}. Míralo dibujado con iconos, de huevos a ballenas azules.`;
    const tPart = k >= 1000 ? ` o ${tText} toneladas` : '';
    const answer = `${noun.charAt(0).toUpperCase() + noun.slice(1)} son aproximadamente ${countPlain}${phraseTail}. En otras unidades: ${lbText} libras${tPart}.`;
    const phraseSentence = phraseHtml ? ` Es ${phraseHtml.replace(/^≈ /, 'aproximadamente ')}.` : '';
    const intro = [
      `<p>El dibujo de arriba muestra <b>${noun}</b> como ${countPlain}: cada icono representa ${unit.es.legend}.${phraseSentence}</p>`,
      `<p>En otras unidades, ${noun} son <b>${lbText} libras</b>${k >= 1000 ? ` o <b>${tText} toneladas</b>` : ''}. Cambia el número en la herramienta o elige otra referencia para el dibujo (huevos, personas, vacas, coches, elefantes…) con el selector «Ver».</p>`,
    ].join('\n      ');
    return {
      section: 'kilos', lang, key: k, k, title, description, h1, intro,
      question: h1, answer, linkLabel: `${fmt(k, 0, lang)} kilos`,
      faqs: [
        { q: h1, a: answer },
        {
          q: `¿Cuántas libras ${verb} ${noun}?`,
          a: `Unas ${lbText} libras. Un kilo equivale a 2,205 libras, y una libra a 0,454 kilos.`,
        },
        ...(k >= 1000 ? [{
          q: `¿Cuántas toneladas ${verb} ${noun}?`,
          a: `${tText} toneladas. Una tonelada métrica son 1.000 kilos.`,
        }] : []),
      ],
    };
  }
  const title = `How heavy is ${noun}? See it with icons | Hectareometer`;
  const h1 = `How heavy is ${noun}?`;
  const phraseTail = phrasePlain ? `: ${phrasePlain}` : '';
  const description = `How heavy is ${noun}? About ${countPlain}${phraseTail}. See it drawn with icons, from eggs to blue whales.`;
  const tPart = k >= 1000 ? ` or ${tText} tonnes` : '';
  const answer = `${noun.charAt(0).toUpperCase() + noun.slice(1)} is about ${countPlain}${phraseTail}. In other units: ${lbText} pounds${tPart}.`;
  const phraseSentence = phraseHtml ? ` It is ${phraseHtml.replace(/^≈ /, 'roughly ')}.` : '';
  const intro = [
    `<p>The drawing above shows <b>${noun}</b> as ${countPlain}: each icon represents ${unit.en.legend}.${phraseSentence}</p>`,
    `<p>In other units, ${noun} is <b>${lbText} pounds</b>${k >= 1000 ? ` or <b>${tText} tonnes</b>` : ''}. Change the number in the tool or pick another reference for the drawing (eggs, people, cows, cars, elephants…) with the "Show" selector.</p>`,
  ].join('\n      ');
  return {
    section: 'kilos', lang, key: k, k, title, description, h1, intro,
    question: h1, answer, linkLabel: `${fmt(k, 0, lang)} kilos`,
    faqs: [
      { q: h1, a: answer },
      {
        q: `How many pounds is ${noun}?`,
        a: `About ${lbText} pounds. One kilo is 2.205 pounds, and one pound is 0.454 kilos.`,
      },
      ...(k >= 1000 ? [{
        q: `How many tonnes is ${noun}?`,
        a: `${tText} tonnes. One metric tonne is 1,000 kilos.`,
      }] : []),
    ],
  };
}

// ---- money landing pages ---------------------------------------------------

// Each language uses its own currency: es → euros (Spanish data), en →
// dollars (US data). The amount is the same, so the pair are hreflang twins.
const MONEY_LANDING_CURRENCY = { es: 'eur', en: 'usd' };
const MONEY_NOUNS = {
  es: { 1e5: '100.000 euros', 1e6: 'un millón de euros', 1e8: 'cien millones de euros', 1e9: 'mil millones de euros', 1e12: 'un billón de euros' },
  en: { 1e5: '$100,000', 1e6: 'one million dollars', 1e8: '100 million dollars', 1e9: 'one billion dollars', 1e12: 'one trillion dollars' },
};

function moneyQuantity(m) {
  return MONEY_QUANTITIES.find(q => q.m === m);
}

function moneyPathFor(lang, m) {
  const prefix = lang === 'es' ? '' : '/en';
  return `${prefix}/${moneyQuantity(m)[lang]}/`;
}

function moneyFullUrl(lang, m) {
  return BASE_URL + moneyPathFor(lang, m);
}

function buildMoneyHreflang(m) {
  const lines = LANGS.map(lg => `<link rel="alternate" hreflang="${lg}" href="${moneyFullUrl(lg, m)}">`);
  lines.push(`<link rel="alternate" hreflang="x-default" href="${moneyFullUrl('es', m)}">`);
  return lines.join('\n');
}

function buildMoneyLangSwitch(lang, m) {
  const other = lang === 'es' ? 'en' : 'es';
  return `<a href="${moneyPathFor(other, m)}" hreflang="${other}">${UI[lang].switchLabel}</a>`;
}

function relatedMoneyLinks(lang, currentM, currentPath) {
  const links = MONEY_QUANTITIES.filter(q => q.m !== currentM)
    .map(q => `        <li><a href="${moneyPathFor(lang, q.m)}">${escapeHtml(moneyPage(lang, q.m).linkLabel)}</a></li>`);
  MONEY_ARTICLES.filter(a => a.lang === lang && a.path !== currentPath)
    .forEach(a => links.push(`        <li><a href="${a.path}">${escapeHtml(a.linkLabel)}</a></li>`));
  const toolLabel = lang === 'es' ? 'La herramienta de dinero' : 'The money tool';
  links.push(`        <li><a href="${moneyPath(lang)}">${toolLabel}</a></li>`);
  return links.join('\n');
}

function moneyPage(lang, m) {
  const curId = MONEY_LANDING_CURRENCY[lang];
  const cur = moneyData.MONEY_CURRENCIES[curId];
  const timeUnit = moneyLib.pickMoneyUnit(m, cur.time);
  const objUnit = moneyLib.pickMoneyUnit(m, cur.objects);
  const noun = MONEY_NOUNS[lang][m];
  const Noun = noun.charAt(0).toUpperCase() + noun.slice(1);
  const headline = moneyLib.buildMoneyHeadline(m, curId, timeUnit, objUnit, lang);
  const equiv = headline.slice(headline.indexOf('≈ ') + 2);
  const bar = moneyLib.buildMoneyTimeBar(m, curId, lang, Number(buildDate().slice(0, 4)));
  const barPlain = bar.caption.replace(/<[^>]+>/g, '');
  const perCapita = moneyLib.buildPerCapita(m, curId, lang).replace(/^≈ /, '');
  const minYears = moneyLib.niceNumber(m / cur.minWageYear, lang);
  const minWage = moneyLib.moneyText(Math.round(cur.minWageYear), curId, lang);
  const zeros = String(m).length - 1;
  const digits = fmt(m, 0, lang);

  if (lang === 'es') {
    // "un millón / un billón" take the singular; the rest are plural.
    const singular = m === 1e6 || m === 1e12;
    const verb = singular ? 'es' : 'son';
    const h1 = `¿Cuánto ${verb} ${noun}?`;
    const title = `${h1} En tiempo de trabajo y en cosas | Hectareómetro`;
    const description = `${Noun} ${verb} ${equiv}. Míralo en tiempo de trabajo, en cosas que conoces${perCapita ? ' y por habitante' : ''}.`;
    const answer = `${Noun} ${verb} aproximadamente ${equiv}. ${barPlain}${perCapita ? ` Repartido entre todos, tocaría a ${perCapita.replace(/ \(.*\)$/, '')}.` : ''}`;
    const scaleNote = m === 1e9
      ? `<p>Ojo con la traducción: <b>mil millones no son un billón</b>. En español un billón es un millón de millones; los mil millones son lo que en inglés se llama <i>billion</i>. Por eso «$1 billion» en un titular estadounidense son mil millones de dólares, no un billón.</p>`
      : m === 1e12
        ? `<p>Ojo con la traducción: <b>un billón español es un <i>trillion</i> en inglés</b>. El <i>billion</i> inglés son solo <a href="/mil-millones-de-euros/">mil millones</a>, mil veces menos. Es el error de traducción más caro de la prensa económica.</p>`
        : '';
    const intro = [
      `<p>Arriba lo tienes dibujado: <b>${noun}</b> ${verb} ${equiv}. La herramienta lo mide de dos maneras, en el tiempo que cuesta ganarlo y en cosas que conoces, con sueldos y precios de España de ${cur.year}.</p>`,
      `<p>${bar.caption} Con el salario mínimo (${minWage} al año) harían falta ${minYears} años.</p>`,
      perCapita ? `<p>Y repartido entre todos, tocaría a ${perCapita}.</p>` : '',
      scaleNote,
      `<p>Cambia la cifra en la herramienta, o elige otra referencia para cada dibujo (días de salario mínimo, vidas laborales, coches, viviendas, fichajes…) con los selectores «Ver».</p>`,
    ].filter(Boolean).join('\n      ');
    return {
      section: 'dinero', lang, key: m, m, title, description, h1, intro,
      question: h1, answer, linkLabel: Noun,
      faqs: [
        { q: h1, a: answer },
        { q: `¿Cuánto se tarda en ganar ${noun}?`, a: `${barPlain} Con el salario mínimo de ${cur.year} (${minWage} al año) harían falta ${minYears} años.` },
        { q: `¿Cuántos ceros tiene ${noun}?`, a: `${Noun} se escribe ${digits}: un 1 seguido de ${zeros} ceros.${m >= 1e9 ? ' En español, un billón es un millón de millones (doce ceros) y mil millones llevan nueve; en inglés, billion son mil millones y trillion, un millón de millones.' : ''}` },
      ],
    };
  }
  const h1 = `How much is ${noun}?`;
  const title = `${h1} In working time and in things | Hectareometer`;
  const description = `${Noun} is ${equiv}. See it in working time, in things you know${perCapita ? ' and per person' : ''}.`;
  const answer = `${Noun} is about ${equiv}. ${barPlain}${perCapita ? ` Shared out among everyone, it comes to ${perCapita.replace(/ \(.*\)$/, '')}.` : ''}`;
  const scaleNote = m === 1e9
    ? `<p>Careful when reading Spanish or most European languages: <b>a billion is not a “billón”</b>. There a billón is a million millions — the English trillion — and a billion is “mil millones”, a thousand millions.</p>`
    : m === 1e12
      ? `<p>Careful when reading Spanish or most European languages: <b>a trillion is a “billón”</b> there, while their “mil millones” is the English <a href="/en/one-billion-dollars/">billion</a>. It is the most expensive translation slip in economic news.</p>`
      : '';
  const intro = [
    `<p>The drawing above shows it: <b>${noun}</b> is ${equiv}. The tool measures it two ways, by the time it takes to earn it and by things you know, with US wages and prices for ${cur.year}.</p>`,
    `<p>${bar.caption} On the federal minimum wage (${minWage} a year) it would take ${minYears} years.</p>`,
    perCapita ? `<p>And shared out among everyone, it comes to ${perCapita}.</p>` : '',
    scaleNote,
    `<p>Change the amount in the tool, or pick another reference for each drawing (days on the minimum wage, working lives, cars, homes, jackpots…) with the “Show” selectors.</p>`,
  ].filter(Boolean).join('\n      ');
  return {
    section: 'dinero', lang, key: m, m, title, description, h1, intro,
    question: h1, answer, linkLabel: Noun,
    faqs: [
      { q: h1, a: answer },
      { q: `How long does it take to earn ${noun}?`, a: `${barPlain} On the federal minimum wage (${minWage} a year) it would take ${minYears} years.` },
      { q: `How many zeros are in ${noun}?`, a: `${Noun} is written ${digits}: a 1 followed by ${zeros} zeros.${m >= 1e9 ? ' A billion has nine zeros and a trillion twelve; in Spanish a “billón” is the twelve-zero one.' : ''}` },
    ],
  };
}

// ---- rendering -----------------------------------------------------------

// Breadcrumb trail for a generated page: home › section tool › page, or
// home › articles hub › page for editorial articles. Used both for the
// visible .breadcrumb-line nav and the BreadcrumbList JSON-LD.
function breadcrumbTrail(page, canonical) {
  const lang = page.lang;
  const ui = UI[lang];
  const items = [{ name: ui.siteName, url: BASE_URL + homePath(lang) }];
  const isArticle = !!page.path;
  if (page.crumbParent) {
    items.push(page.crumbParent);
  } else if (isArticle) {
    items.push({ name: ui.navArticles, url: BASE_URL + articlesHubPath(lang) });
  } else if (page.section === 'distancias') {
    items.push({ name: ui.navDistances, url: BASE_URL + distancesPath(lang) });
  } else if (page.section === 'litros') {
    items.push({ name: ui.navLiters, url: BASE_URL + litersPath(lang) });
  } else if (page.section === 'kilos') {
    items.push({ name: ui.navKilos, url: BASE_URL + kilosPath(lang) });
  } else if (page.section === 'dinero') {
    items.push({ name: ui.navMoney, url: BASE_URL + moneyPath(lang) });
  }
  // Hectare landings hang straight off the home (the hectares tool IS the home)
  items.push({ name: page.linkLabel, url: canonical });
  return items;
}

function buildBreadcrumbHtml(items, lang) {
  const ariaLabel = lang === 'es' ? 'Ruta de navegación' : 'Breadcrumb';
  const lis = items.map((it, i) => i === items.length - 1
    ? `    <li><span aria-current="page">${escapeHtml(it.name)}</span></li>`
    : `    <li><a href="${it.url.replace(BASE_URL, '')}">${escapeHtml(it.name)}</a></li>`);
  return `<nav class="breadcrumb-line" aria-label="${ariaLabel}">\n  <ol>\n${lis.join('\n')}\n  </ol>\n</nav>`;
}

// THE single source of a page's FAQ. Both the FAQPage JSON-LD and the visible
// <dl class="faq"> are built from this list, so they cannot drift apart — which
// is exactly what had happened: every quantity landing shipped FAQPage markup
// with a question that appeared nowhere on the page. Pages may carry a `faqs`
// array ([{ q, a }, ...]); otherwise their single question/answer is used.
// The strings are PLAIN TEXT (no HTML): they go verbatim into the JSON-LD.
function faqsFor(page) {
  return page.faqs || [{ q: page.question, a: page.answer }];
}

// Visible FAQ block for the quantity landings. Editorial articles (page.path)
// hand-write their <dl class="faq"> inside `intro`, with links inside, so they
// are skipped here and keep owning their own markup.
function faqBlockHtml(page) {
  if (page.path) return '';
  const faqs = faqsFor(page).filter(f => f && f.q && f.a);
  if (!faqs.length) return '';
  const items = faqs
    .map(f => `        <dt>${escapeHtml(f.q)}</dt>\n        <dd>${escapeHtml(f.a)}</dd>`)
    .join('\n\n');
  return `
      <h2>${UI[page.lang].faqHeading}</h2>
      <dl class="faq">
${items}
      </dl>
`;
}

function buildJsonLd(page, canonical, breadcrumbItems) {
  const faqs = faqsFor(page);
  const graph = [
    {
      '@type': 'FAQPage',
      'inLanguage': page.lang,
      'mainEntity': faqs.map(f => ({
        '@type': 'Question',
        'name': f.q,
        'acceptedAnswer': { '@type': 'Answer', 'text': f.a },
      })),
    },
    {
      '@type': 'BreadcrumbList',
      'itemListElement': breadcrumbItems.map((it, i) => ({
        '@type': 'ListItem',
        'position': i + 1,
        'name': it.name,
        'item': it.url,
      })),
    },
  ];
  // Editorial articles additionally get Article markup (dates come from the
  // article objects; bump `modified` when their content changes).
  if (page.path && page.published) {
    graph.push({
      '@type': 'Article',
      'headline': page.h1,
      'description': page.description,
      'inLanguage': page.lang,
      'datePublished': page.published,
      'dateModified': page.modified || page.published,
      'author': { '@type': 'Person', 'name': 'David González Diez' },
      'publisher': {
        '@type': 'Organization',
        'name': UI[page.lang].siteName,
        'logo': { '@type': 'ImageObject', 'url': `${BASE_URL}/images/logo.png` },
      },
      'image': ogImageUrl(page),
      'mainEntityOfPage': canonical,
    });
  }
  return JSON.stringify({ '@context': 'https://schema.org', '@graph': graph }, null, 2);
}

// Article cards of the page's own family (excluding itself) + a link to the
// hub. Empty when the family has no other articles (e.g. kilos, for now).
function relatedArticlesBlock(page) {
  const lang = page.lang;
  const family = page.section === 'litros' ? 'litros' : page.section === 'kilos' ? 'kilos' : page.section === 'distancias' ? 'distancias' : page.section === 'dinero' ? 'dinero' : 'hectareas';
  const articles = articlesForLang(lang).filter(a => a.family === family && a.key !== page.key);
  if (!articles.length) return '';
  const ui = UI[lang];
  return `  <section class="section">
    <h2 class="eyebrow">${escapeHtml(ui.articlesHeading)}</h2>
    <div class="card-grid">
${articles.map(a => buildArticleCard(a, lang)).join('\n')}
    </div>
    <p><a href="${articlesHubPath(lang)}">${escapeHtml(ui.allArticles)}</a></p>
  </section>`;
}

function buildHreflang(key) {
  // 1 ha: the Spanish twin is the home, whose own English pair is /en/, so
  // the pair would not be reciprocal. Only the English page is declared.
  if (Number(key) === 1) return `<link rel="alternate" hreflang="en" href="${fullUrl('en', key)}">`;
  const lines = LANGS.map(l => `<link rel="alternate" hreflang="${l}" href="${fullUrl(l, key)}">`);
  lines.push(`<link rel="alternate" hreflang="x-default" href="${fullUrl('es', key)}">`);
  return lines.join('\n');
}

function buildLangSwitch(lang, key) {
  const other = lang === 'es' ? 'en' : 'es';
  return `<a href="${pathFor(other, key)}" hreflang="${other}">${UI[lang].switchLabel}</a>`;
}

// Quantity chips only: articles now live in their own cards block
// (relatedArticlesBlock), not mixed in with the amounts.
function relatedLinks(lang, currentKey) {
  const hub = currentKey === 'unidades-superficie' ? []
    : [`        <li><a href="${AREA_UNITS_ALTERNATES[lang]}">${escapeHtml(UI[lang].areaUnitsChipLabel)}</a></li>`];
  return hub.concat(KEYS.filter(k => k !== currentKey)
    .map(k => `        <li><a href="${pathFor(lang, k)}">${escapeHtml(buildPage(lang, k).linkLabel)}</a></li>`))
    .concat(`        <li><a href="${converterPath(lang)}">${escapeHtml(UI[lang].converterChipLabel)}</a></li>`)
    .join('\n');
}

// ---- articles hub (/articulos/, /en/articles/) -----------------------------

const TEMPLATE_HUB = fs.readFileSync(path.join(__dirname, 'template-hub.html'), 'utf8');

// One .card-article. Also reused (as a hand-copied pattern) by the homepages
// and tool pages, so keep the markup in sync with them if it changes.
function buildArticleCard(article, lang) {
  const ui = UI[lang];
  const kicker = ui.familyLabels[article.family] || '';
  return `        <div class="card card-article">
          <a href="${article.path}">
            <span class="card-kicker">${escapeHtml(kicker)}</span>
            <h3>${escapeHtml(article.h1)}</h3>
            <p>${escapeHtml(article.description)}</p>
            <span class="card-cta">${escapeHtml(ui.hubRead)}</span>
          </a>
        </div>`;
}

function buildHubHreflang() {
  const lines = LANGS.map(lg => `<link rel="alternate" hreflang="${lg}" href="${BASE_URL + articlesHubPath(lg)}">`);
  lines.push(`<link rel="alternate" hreflang="x-default" href="${BASE_URL + articlesHubPath('es')}">`);
  return lines.join('\n');
}

// CollectionPage + ItemList. The en hub legitimately lists fewer items than
// the es one (some articles are Spanish-only): equivalent listings, not
// identical ones.
function buildHubJsonLd(lang, articles, crumbs) {
  const ui = UI[lang];
  return JSON.stringify({
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'CollectionPage',
        'name': ui.hubH1,
        'description': ui.hubDescription,
        'inLanguage': lang,
        'url': BASE_URL + articlesHubPath(lang),
      },
      {
        '@type': 'ItemList',
        'itemListElement': articles.map((a, i) => ({
          '@type': 'ListItem',
          'position': i + 1,
          'name': a.h1,
          'url': BASE_URL + a.path,
        })),
      },
      {
        '@type': 'BreadcrumbList',
        'itemListElement': crumbs.map((it, i) => ({
          '@type': 'ListItem',
          'position': i + 1,
          'name': it.name,
          'item': it.url,
        })),
      },
    ],
  }, null, 2);
}

// ---- volume converter (/litros-a-galones/, /en/liters-to-gallons/) ----------
//
// Phase 0c of the series «El origen de las unidades» (slot 2026-11-23). Unlike
// the area and distance converters, which are hand pages, this one is
// GENERATED: every figure in the copy is computed with js/volume-converter.js
// from the exact factors in js/volume-converter-data.js, and the chrome can
// never drift. The visible FAQ and the FAQPage JSON-LD come from the same
// `faqs` array (the JSON-LD gets the answers with the tags stripped).
// Fuel economy: l/100 km = 235,2146 / mpg (US) = 282,4809 / mpg (imperial),
// which is just 100 × litres per gallon / kilometres per mile.
const TEMPLATE_CONVERTER = fs.readFileSync(path.join(__dirname, 'template-converter.html'), 'utf8');
const volumeLib = require('../js/volume-converter.js');

function volumeConverterPath(lang) {
  return lang === 'es' ? '/litros-a-galones/' : '/en/liters-to-gallons/';
}

function volumeConverterContent(lang) {
  const es = lang === 'es';
  const self = volumeConverterPath(lang);
  const tool = litersPath(lang);
  const locale = es ? 'es-ES' : 'en-GB';
  // n units of `from` expressed in `to`, with the converter's own rounding.
  const c = (n, from, to) => {
    const v = volumeLib.convertVolume(n, from, to);
    return v.toLocaleString(locale, { maximumFractionDigits: volumeLib.volumeDecimals(v), useGrouping: 'always' });
  };
  const n0 = v => v.toLocaleString(locale, { maximumFractionDigits: 2, useGrouping: 'always' });
  const fix = (v, d) => v.toLocaleString(locale, { minimumFractionDigits: d, maximumFractionDigits: d });
  const KM_PER_MILE = 1.609344;
  const l100 = (mpg, galId) => fix(100 * volumeLib.volumeUnitById(galId).l / (mpg * KM_PER_MILE), 1);
  const unit = id => volumeLib.volumeUnitById(id)[lang];
  const options = (es ? ['l', 'gal', 'galuk', 'ml', 'm3', 'hm3', 'pt', 'ptuk', 'floz', 'flozuk', 'bbl']
    : ['gal', 'l', 'galuk', 'floz', 'flozuk', 'pt', 'ptuk', 'ml', 'm3', 'hm3', 'bbl'])
    .map((id, i) => `            <option value="${id}"${i === 0 ? ' selected' : ''}>${escapeHtml(unit(id).many)}</option>`).join('\n');
  const panel = `          <label for="volume-value">${es ? '¿Cuánto son' : 'How much is'}</label>
          <input type="text" id="volume-value" class="customizable-parameter" inputmode="decimal" autocomplete="off" maxlength="15">
          <select id="volume-unit" aria-label="${es ? 'Unidad de volumen' : 'Volume unit'}">
${options}
          </select>
          <label for="volume-value">?</label>`;
  const row1 = id => `          <tr><td><b>${c(1, es ? 'l' : 'gal', id)}</b> ${unit(id).symbol}</td><td>${unit(id).many}</td></tr>`;

  if (es) {
    const litres = [1, 5, 10, 20, 50, 100, 1000];
    const gallons = [1, 5, 10, 15, 42, 100, 1000];
    const body = `      <p>
        Un litro son <b>${c(1, 'l', 'gal')} galones de Estados Unidos</b> y un galón de Estados Unidos son
        <b>${c(1, 'gal', 'l')} litros</b>. Ojo, porque hay dos galones: el <b>imperial</b>, el del Reino
        Unido, tiene <b>${c(1, 'galuk', 'l')} litros</b>, un 20 % más. Con el conversor de arriba puedes pasar
        cualquier cantidad entre litros, galones, mililitros, metros cúbicos, pintas, onzas
        líquidas, barriles de petróleo y hectómetros cúbicos, en los dos sentidos. Y si quieres
        <i>ver</i> cuánto es esa cantidad, la <a href="${tool}">herramienta de litros</a> la dibuja
        en bidones, bañeras, camiones cisterna o piscinas olímpicas.
      </p>

      <h2>Tabla de equivalencias: ¿cuánto es un litro?</h2>
      <table class="equiv-table">
        <thead><tr><th>1 litro equivale a</th><th>Unidad</th></tr></thead>
        <tbody>
${['gal', 'galuk', 'pt', 'ptuk', 'floz', 'flozuk', 'ml', 'm3'].map(row1).join('\n')}
        </tbody>
      </table>

      <h2>Tabla de litros a galones</h2>
      <p>Las conversiones más buscadas, ya calculadas. Pincha en cualquier cantidad para verla dibujada:</p>
      <table class="equiv-table">
        <thead><tr><th>Litros</th><th>Galones de EE. UU.</th><th>Galones imperiales</th></tr></thead>
        <tbody>
${litres.map(n => `          <tr><td><a href="${tool}?l=${n}">${n0(n)} ${n === 1 ? 'litro' : 'litros'}</a></td><td>${c(n, 'l', 'gal')}</td><td>${c(n, 'l', 'galuk')}</td></tr>`).join('\n')}
        </tbody>
      </table>

      <h2>Tabla de galones a litros</h2>
      <table class="equiv-table">
        <thead><tr><th>Galones</th><th>Litros (galón de EE. UU.)</th><th>Litros (galón imperial)</th></tr></thead>
        <tbody>
${gallons.map(n => `          <tr><td><a href="${tool}?l=${n}&u=gal">${n0(n)} ${n === 1 ? 'galón' : 'galones'}</a>${n === 42 ? ' (un barril de petróleo)' : ''}</td><td>${c(n, 'gal', 'l')}</td><td>${c(n, 'galuk', 'l')}</td></tr>`).join('\n')}
        </tbody>
      </table>

      <h2>Por qué hay dos galones</h2>
      <p>
        Porque son dos unidades distintas que comparten nombre. El <b>galón de Estados Unidos</b>
        se define como 231 pulgadas cúbicas exactas, que son ${c(1, 'gal', 'l')} litros. El
        <b>galón imperial</b>, el del Reino Unido, Canadá e Irlanda, son ${c(1, 'galuk', 'l')} litros exactos.
        La diferencia no es pequeña: el imperial es un <b>20 % mayor</b>, así que un coche que
        hace 40 millas por galón en Londres hace solo 33 en Nueva York con la misma gasolina.
      </p>
      <p>
        Lo mismo pasa con sus divisiones, y aquí el orden se invierte. La <b>pinta</b> imperial
        (${c(1, 'ptuk', 'ml')} ml) es mayor que la estadounidense (${c(1, 'pt', 'ml')} ml), pero la <b>onza
        líquida</b> imperial (${c(1, 'flozuk', 'ml')} ml) es menor que la estadounidense
        (${c(1, 'floz', 'ml')} ml), porque el galón imperial se reparte en 160 onzas y el de Estados
        Unidos en 128.
      </p>

      <h2>Consumo de un coche: de millas por galón a litros a los 100</h2>
      <p>
        En Estados Unidos y el Reino Unido el consumo se da al revés que aquí: no en litros cada
        100 km, sino en millas por galón (mpg). Cuanto más alto el número, menos gasta. Y como
        cada país usa su galón, la misma cifra no significa lo mismo:
      </p>
      <table class="equiv-table">
        <thead><tr><th>Millas por galón</th><th>l/100 km (EE. UU.)</th><th>l/100 km (Reino Unido)</th></tr></thead>
        <tbody>
${[20, 30, 40, 50, 60].map(m => `          <tr><td>${m} mpg</td><td>${l100(m, 'gal')}</td><td>${l100(m, 'galuk')}</td></tr>`).join('\n')}
        </tbody>
      </table>

      <h2>Metros cúbicos, hectómetros cúbicos y barriles</h2>
      <p>
        Un <b>metro cúbico</b> son exactamente 1.000 litros: es la unidad de la factura del agua.
        Un <a href="/cuanto-es-un-hectometro-cubico/"><b>hectómetro cúbico</b></a> son mil
        millones de litros, un cubo de 100 metros de lado, y es la unidad en la que se miden los
        embalses. Y el <b>barril de petróleo</b> son 42 galones de Estados Unidos:
        ${c(1, 'bbl', 'l')} litros.
      </p>

      <h2>Ejemplos de conversiones</h2>
      <p>Pincha en cualquiera de estas conversiones y la verás calculada arriba:</p>
      <ul class="examples-list">
        <li><a href="${self}?l=1&u=gal">1 galón de EE. UU. en litros</a></li>
        <li><a href="${self}?l=1&u=galuk">1 galón imperial en litros</a></li>
        <li><a href="${self}?l=1&u=ptuk">1 pinta imperial en mililitros</a></li>
        <li><a href="${self}?l=12&u=floz">12 onzas líquidas (una lata) en mililitros</a></li>
        <li><a href="${self}?l=1&u=bbl">1 barril de petróleo en litros</a></li>
        <li><a href="${self}?l=1&u=m3">1 metro cúbico en litros y galones</a></li>
      </ul>
      <div class="chip-group">
        <span class="chip-group-label">Mira estas cantidades dibujadas</span>
        <ul class="related-links">
          <li><a href="${tool}?l=1&u=gal">Un galón</a></li>
          <li><a href="${literPathFor(lang, 1000)}">1.000 litros (un metro cúbico)</a></li>
          <li><a href="/cuantos-litros-piscina-olimpica/">Una piscina olímpica</a></li>
          <li><a href="${tool}">La herramienta de litros</a></li>
          <li><a href="/hectareas-a-metros-cuadrados/">Conversor de superficies</a></li>
          <li><a href="/kilometros-a-millas/">Conversor de distancias</a></li>
        </ul>
      </div>`;
    const faqs = [
      { q: '¿Cuántos litros tiene un galón?', a: `Un galón de Estados Unidos tiene <b><a href="${self}?l=1&u=gal">${c(1, 'gal', 'l')} litros</a></b> y un galón imperial, el del Reino Unido, <a href="${self}?l=1&u=galuk">${c(1, 'galuk', 'l')} litros</a>. Los dos valores son exactos por definición.` },
      { q: '¿Cuántos galones es un litro?', a: `Un litro son ${c(1, 'l', 'gal')} galones de Estados Unidos, o ${c(1, 'l', 'galuk')} galones imperiales. De cabeza: un galón estadounidense son casi cuatro litros, y uno imperial, cuatro y medio.` },
      { q: '¿Por qué el galón de Estados Unidos y el del Reino Unido son distintos?', a: `Porque son dos unidades diferentes con el mismo nombre. El de Estados Unidos se define como 231 pulgadas cúbicas (${c(1, 'gal', 'l')} litros) y el imperial son ${c(1, 'galuk', 'l')} litros exactos: un 20 % más.` },
      { q: '¿Cuántos litros tiene un metro cúbico?', a: `Un metro cúbico tiene <a href="${literPathFor(lang, 1000)}">1.000 litros</a> exactos, que son ${c(1, 'm3', 'gal')} galones de Estados Unidos. Un litro es un decímetro cúbico: un cubo de 10 cm de lado.` },
      { q: '¿Cuántos mililitros tiene una onza líquida?', a: `Una onza líquida de Estados Unidos son ${c(1, 'floz', 'ml')} ml y una imperial, ${c(1, 'flozuk', 'ml')} ml. Una lata de refresco estadounidense de 12 onzas son ${c(12, 'floz', 'ml')} ml.` },
      { q: '¿Cuántos litros tiene un barril de petróleo?', a: `Un barril de petróleo son 42 galones de Estados Unidos, es decir, <a href="${self}?l=1&u=bbl">${c(1, 'bbl', 'l')} litros</a>. Es una unidad de cuenta: hoy el crudo no viaja en barriles.` },
    ];
    const closing = `      <p>
        ¿Quieres ver una cantidad en lugar de solo convertirla? Prueba la
        <a href="${tool}">herramienta de litros</a>, que la dibuja en objetos que conoces. También
        tenemos herramientas de <a href="/">superficies</a>, <a href="/distancias/">distancias</a>
        y <a href="/kilos/">kilos</a>, un <a href="/hectareas-a-metros-cuadrados/">conversor de
        superficies</a> y un <a href="/kilometros-a-millas/">conversor de distancias</a>.
      </p>`;
    return {
      title: 'Litros a galones: conversor de volumen (l, gal, ml, m³) | Hectareómetro',
      ogTitle: 'Litros a galones: conversor de volumen',
      description: `Un litro son ${c(1, 'l', 'gal')} galones de EE. UU. y un galón son ${c(1, 'gal', 'l')} litros (${c(1, 'galuk', 'l')} el imperial). Convierte al instante litros, galones, mililitros, metros cúbicos, pintas y onzas líquidas.`,
      h1: 'Litros a galones: conversor de volumen',
      appName: 'Hectareómetro — Conversor de volumen',
      appDescription: 'Conversor de unidades de volumen: litros, galones de EE. UU. e imperiales, mililitros, metros cúbicos, hectómetros cúbicos, pintas, onzas líquidas y barriles.',
      articlesHeading: 'Artículos sobre litros',
      faqHeading: 'Preguntas frecuentes sobre litros y galones',
      panel, body, faqs, closing,
    };
  }

  const gallons = [1, 5, 10, 15, 20, 42, 100, 1000];
  const litres = [1, 5, 10, 20, 50, 100, 1000];
  const body = `      <p>
        A US gallon is <b>${c(1, 'gal', 'l')} litres</b> and a litre is <b>${c(1, 'l', 'gal')} US gallons</b>.
        Mind which gallon you mean, though: the <b>imperial</b> gallon used in the UK is
        <b>${c(1, 'galuk', 'l')} litres</b>, 20% bigger. The converter above turns any amount between
        litres, gallons, millilitres, cubic metres, pints, fluid ounces, oil barrels and cubic
        hectometres, in either direction. And if you want to <i>see</i> how much that is, the
        <a href="${tool}">liters tool</a> draws it in drums, bathtubs, tanker trucks or Olympic
        pools.
      </p>

      <h2>Equivalence table: how much is a US gallon?</h2>
      <table class="equiv-table">
        <thead><tr><th>1 US gallon equals</th><th>Unit</th></tr></thead>
        <tbody>
${['l', 'galuk', 'pt', 'ptuk', 'floz', 'flozuk', 'ml', 'm3'].map(row1).join('\n')}
        </tbody>
      </table>

      <h2>Gallons to litres table</h2>
      <p>The most searched conversions, already worked out. Click any amount to see it drawn:</p>
      <table class="equiv-table">
        <thead><tr><th>Gallons</th><th>Litres (US gallon)</th><th>Litres (imperial gallon)</th></tr></thead>
        <tbody>
${gallons.map(n => `          <tr><td><a href="${tool}?l=${n}&u=gal">${n0(n)} ${n === 1 ? 'gallon' : 'gallons'}</a>${n === 42 ? ' (one oil barrel)' : ''}</td><td>${c(n, 'gal', 'l')}</td><td>${c(n, 'galuk', 'l')}</td></tr>`).join('\n')}
        </tbody>
      </table>

      <h2>Litres to gallons table</h2>
      <table class="equiv-table">
        <thead><tr><th>Litres</th><th>US gallons</th><th>Imperial gallons</th></tr></thead>
        <tbody>
${litres.map(n => `          <tr><td><a href="${tool}?l=${n}&u=l">${n0(n)} ${n === 1 ? 'litre' : 'litres'}</a></td><td>${c(n, 'l', 'gal')}</td><td>${c(n, 'l', 'galuk')}</td></tr>`).join('\n')}
        </tbody>
      </table>

      <h2>Why there are two gallons</h2>
      <p>
        Because they are two different units that share a name. The <b>US gallon</b> is defined
        as exactly 231 cubic inches, which is ${c(1, 'gal', 'l')} litres. The <b>imperial gallon</b>,
        used in the UK, Canada and Ireland, is exactly ${c(1, 'galuk', 'l')} litres. The gap is not
        small: the imperial one is <b>20% bigger</b>, so a car that does 40 miles per gallon in
        London does only 33 in New York on the same fuel.
      </p>
      <p>
        The same goes for their subdivisions, and here the order flips. The imperial <b>pint</b>
        (${c(1, 'ptuk', 'ml')} mL) is bigger than the US one (${c(1, 'pt', 'ml')} mL), but the imperial
        <b>fluid ounce</b> (${c(1, 'flozuk', 'ml')} mL) is smaller than the US one
        (${c(1, 'floz', 'ml')} mL), because the imperial gallon is split into 160 ounces and the US
        gallon into 128.
      </p>

      <h2>Fuel economy: miles per gallon to litres per 100 km</h2>
      <p>
        The US and the UK quote fuel economy the other way round from most of the world: not
        litres per 100 km, but miles per gallon. The higher the number, the less fuel. And since
        each country uses its own gallon, the same figure does not mean the same thing:
      </p>
      <table class="equiv-table">
        <thead><tr><th>Miles per gallon</th><th>L/100 km (US mpg)</th><th>L/100 km (UK mpg)</th></tr></thead>
        <tbody>
${[20, 30, 40, 50, 60].map(m => `          <tr><td>${m} mpg</td><td>${l100(m, 'gal')}</td><td>${l100(m, 'galuk')}</td></tr>`).join('\n')}
        </tbody>
      </table>

      <h2>Cubic metres, cubic hectometres and barrels</h2>
      <p>
        A <b>cubic metre</b> is exactly 1,000 litres, or ${c(1, 'm3', 'gal')} US gallons: it is the
        unit on a water bill in most of the world. A <b>cubic hectometre</b> is a billion litres,
        a cube 100 metres on each side, and it is how reservoirs are measured in Spain. And the
        <b>oil barrel</b> is 42 US gallons: ${c(1, 'bbl', 'l')} litres.
      </p>

      <h2>Example conversions</h2>
      <p>Click any of these and it is worked out above:</p>
      <ul class="examples-list">
        <li><a href="${self}?l=1&u=l">1 litre in gallons</a></li>
        <li><a href="${self}?l=1&u=galuk">1 imperial gallon in litres</a></li>
        <li><a href="${self}?l=1&u=ptuk">1 imperial pint in millilitres</a></li>
        <li><a href="${self}?l=12&u=floz">12 fluid ounces (a can) in millilitres</a></li>
        <li><a href="${self}?l=1&u=bbl">1 oil barrel in litres and gallons</a></li>
        <li><a href="${self}?l=1&u=m3">1 cubic metre in litres and gallons</a></li>
      </ul>
      <div class="chip-group">
        <span class="chip-group-label">See these amounts drawn</span>
        <ul class="related-links">
          <li><a href="${tool}?l=1&u=gal">One gallon</a></li>
          <li><a href="${literPathFor(lang, 1000)}">1,000 litres (a cubic metre)</a></li>
          <li><a href="/en/how-many-litres-in-an-olympic-swimming-pool/">An Olympic swimming pool</a></li>
          <li><a href="${tool}">The liters tool</a></li>
          <li><a href="/en/hectares-to-square-meters/">Area converter</a></li>
          <li><a href="/en/kilometers-to-miles/">Distance converter</a></li>
        </ul>
      </div>`;
  const faqs = [
    { q: 'How many litres are in a gallon?', a: `A US gallon is <b><a href="${self}?l=1&u=gal">${c(1, 'gal', 'l')} litres</a></b> and an imperial (UK) gallon is <a href="${self}?l=1&u=galuk">${c(1, 'galuk', 'l')} litres</a>. Both values are exact by definition.` },
    { q: 'How many gallons are in a litre?', a: `A litre is ${c(1, 'l', 'gal')} US gallons, or ${c(1, 'l', 'galuk')} imperial gallons. As a rule of thumb, a US gallon is almost four litres and an imperial gallon four and a half.` },
    { q: 'Why are the US gallon and the UK gallon different?', a: `Because they are two different units with the same name. The US gallon is defined as 231 cubic inches (${c(1, 'gal', 'l')} litres) and the imperial gallon is exactly ${c(1, 'galuk', 'l')} litres: 20% more.` },
    { q: 'How many litres are in a cubic metre?', a: `A cubic metre is exactly <a href="${literPathFor(lang, 1000)}">1,000 litres</a>, which is ${c(1, 'm3', 'gal')} US gallons. A litre is a cubic decimetre: a cube 10 cm on each side.` },
    { q: 'How many millilitres are in a fluid ounce?', a: `A US fluid ounce is ${c(1, 'floz', 'ml')} mL and an imperial one is ${c(1, 'flozuk', 'ml')} mL. A 12-ounce US soda can is ${c(12, 'floz', 'ml')} mL.` },
    { q: 'How many litres are in a barrel of oil?', a: `An oil barrel is 42 US gallons, that is, <a href="${self}?l=1&u=bbl">${c(1, 'bbl', 'l')} litres</a>. It is a unit of account: crude oil no longer travels in barrels.` },
  ];
  const closing = `      <p>
        Want to see an amount instead of just converting it? Try the
        <a href="${tool}">liters tool</a>, which draws it in things you know. We also have tools
        for <a href="/en/">areas</a>, <a href="/en/distances/">distances</a> and
        <a href="/en/kilos/">weights</a>, an <a href="/en/hectares-to-square-meters/">area
        converter</a> and a <a href="/en/kilometers-to-miles/">distance converter</a>.
      </p>`;
  return {
    title: 'Liters to gallons: volume converter (L, gal, mL, fl oz) | Hectareometer',
    ogTitle: 'Liters to gallons: volume converter',
    description: `A US gallon is ${c(1, 'gal', 'l')} litres and a litre is ${c(1, 'l', 'gal')} US gallons (an imperial gallon is ${c(1, 'galuk', 'l')} litres). Convert litres, gallons, millilitres, cubic metres, pints and fluid ounces instantly.`,
    h1: 'Liters to gallons: volume converter',
    appName: 'Hectareometer — Volume converter',
    appDescription: 'Volume unit converter: litres, US and imperial gallons, millilitres, cubic metres, cubic hectometres, pints, fluid ounces and oil barrels.',
    articlesHeading: 'Articles about litres',
    faqHeading: 'Frequently asked questions about litres and gallons',
    panel, body, faqs, closing,
  };
}

function writeVolumeConverter(lang) {
  const ui = UI[lang];
  const p = volumeConverterContent(lang);
  const other = lang === 'es' ? 'en' : 'es';
  const url = BASE_URL + volumeConverterPath(lang);
  const plain = html => html.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
  const hreflang = LANGS.map(lg => `<link rel="alternate" hreflang="${lg}" href="${BASE_URL + volumeConverterPath(lg)}">`)
    .concat(`<link rel="alternate" hreflang="x-default" href="${BASE_URL + volumeConverterPath('es')}">`).join('\n');
  const jsonLd = JSON.stringify({
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'WebApplication',
        'name': p.appName,
        'url': url,
        'description': p.appDescription,
        'applicationCategory': 'UtilitiesApplication',
        'operatingSystem': 'Web',
        'inLanguage': lang,
        'image': BASE_URL + '/images/logo.png',
        'offers': { '@type': 'Offer', 'price': '0', 'priceCurrency': lang === 'es' ? 'EUR' : 'USD' },
        'author': { '@type': 'Person', 'name': 'David González Diez' },
      },
      {
        '@type': 'FAQPage',
        'mainEntity': p.faqs.map(f => ({
          '@type': 'Question',
          'name': f.q,
          'acceptedAnswer': { '@type': 'Answer', 'text': plain(f.a) },
        })),
      },
    ],
  }, null, 2);
  const articles = articlesForLang(lang).filter(a => a.family === 'litros');
  const articlesBlock = articles.length ? `  <section class="section prose">
      <h2>${escapeHtml(p.articlesHeading)}</h2>
      <div class="card-grid">
${articles.map(a => buildArticleCard(a, lang)).join('\n')}
      </div>
      <p><a href="${articlesHubPath(lang)}">${escapeHtml(ui.allArticles)}</a></p>
  </section>` : '';
  const faq = `      <h2>${escapeHtml(p.faqHeading)}</h2>
      <dl class="faq">
${p.faqs.map(f => `        <dt>${escapeHtml(f.q)}</dt>\n        <dd>${f.a}</dd>`).join('\n\n')}
      </dl>
${p.closing}`;
  const repl = {
    LANG: ui.htmlLang,
    PAGE_LANG: lang,
    HREFLANG: hreflang,
    CANONICAL: url,
    TITLE: escapeHtml(p.title),
    OG_TITLE: escapeHtml(p.ogTitle),
    DESCRIPTION: escapeHtml(p.description),
    SITE_NAME: ui.siteName,
    OG_LOCALE: ui.ogLocale,
    JSON_LD: jsonLd,
    OG_IMAGE_TAGS: ogImageTags({ lang, slug: 'volume-converter' }),
    TOOL_SCRIPTS: '<script type="text/javascript" src="/js/volume-converter-data.js"></script>\n<script type="text/javascript" src="/js/volume-converter.js"></script>',
    H1: escapeHtml(p.h1),
    SUB: escapeHtml(p.description),
    PANEL: p.panel,
    RESULTS_ID: 'volume-results',
    BODY: p.body,
    ARTICLES_BLOCK: articlesBlock,
    FAQ: faq,
    ...chromeFor(lang, 'conv-vol', `<a href="${volumeConverterPath(other)}" hreflang="${other}">${ui.switchLabel}</a>`, false),
  };
  let out = TEMPLATE_CONVERTER;
  Object.keys(repl).forEach(k => {
    out = out.split('{{' + k + '}}').join(repl[k]);
  });
  const dir = path.join(ROOT, volumeConverterPath(lang).replace(/^\/+|\/+$/g, ''));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'index.html'), out);
  console.log(`generated ${volumeConverterPath(lang)}`);
  return { lang, slug: lang === 'es' ? 'litros-a-galones' : 'liters-to-gallons', path: volumeConverterPath(lang), label: ui.navVolumeConverter, title: p.title };
}

// ---- about page (/acerca-de/, /en/about/) -----------------------------------
//
// Text approved by David on 2026-11-24. It is a disclosure, so keep it true:
// if the way the site is made changes (another model, human-written pieces),
// change the copy in BOTH languages.
const TEMPLATE_ABOUT = fs.readFileSync(path.join(__dirname, 'template-about.html'), 'utf8');
const REPO_URL = 'https://github.com/penguinjournals/hectareometro';
// Contact is a plain-text, obfuscated e-mail on purpose (no mailto link, no
// X profile: David's account no longer exists). Asked by David, 2026-11-24.

const ABOUT = {
  es: {
    footerLabel: 'Acerca de · Hecho con IA',
    crumb: 'Acerca de',
    title: 'Acerca de Hectareómetro: una persona y una IA | Hectareómetro',
    description: 'Hectareómetro lo dirige una persona, David González Diez, y lo escribe en su mayor parte un agente de inteligencia artificial. Quién hace qué y cómo se comprueban las cifras.',
    h1: 'Quién hace Hectareómetro, y qué parte hace una IA',
    sub: 'Hectareómetro lo dirige una persona y lo escribe, en su mayor parte, una inteligencia artificial. Creo que tienes derecho a saberlo antes de fiarte de una cifra.',
    body: `    <h2>La persona</h2>
    <p>
      Me llamo David González Diez. Monté Hectareómetro en 2017 por una razón sencilla: cada
      verano oía en las noticias que habían ardido miles de hectáreas y no era capaz de imaginar
      cuánto era eso. La primera versión hacía una sola cosa: dibujar
      <a href="/">un círculo de N hectáreas sobre un mapa</a>. Sigo siendo quien decide qué se
      construye y qué se publica, y el responsable de lo que lees aquí.
    </p>

    <h2>La IA</h2>
    <p>
      Desde 2026 trabajo con un agente de inteligencia artificial: Claude, de Anthropic. Hace casi
      todo el trabajo de teclado. Escribe <a href="/articulos/">los artículos</a> y los textos de
      las páginas, busca y contrasta los datos, programa las herramientas y traduce al inglés. Yo
      le marco qué hacer, reviso el resultado y corrijo el rumbo.
    </p>
    <p>
      Lo digo sin rodeos para que no parezca otra cosa: <b>prácticamente todo el contenido de esta
      web lo ha redactado una IA, no yo</b>.
    </p>

    <h2>Cómo intentamos no equivocarnos</h2>
    <ul>
      <li>Las cifras se contrastan con fuentes antes de publicarse. Cuando un dato es una
        estimación o las fuentes no coinciden, el texto lo dice.</li>
      <li>Las fuentes quedan anotadas en <a href="${REPO_URL}" rel="noopener">el código de la
        web, que es público</a>.</li>
      <li>Las conversiones no las «recuerda» la IA: las calcula el código con factores
        exactos.</li>
      <li>Los mapas son de Google Maps y de OpenStreetMap.</li>
      <li>Aun así, una IA se equivoca, y yo también. Ya hemos corregido errores publicados y
        volverá a pasar.</li>
    </ul>

    <h2>Si ves un error</h2>
    <p>
      Escríbeme a dgonzalezdiez [arroba] gmail.com. Lo reviso yo.
    </p>`,
  },
  en: {
    footerLabel: 'About · Made with AI',
    crumb: 'About',
    title: 'About Hectareometer: one person and an AI | Hectareometer',
    description: 'Hectareometer is run by one person, David González Diez, and written for the most part by an AI agent. Who does what, and how the figures are checked.',
    h1: 'Who makes Hectareometer, and which part an AI does',
    sub: 'Hectareometer is run by one person and written, for the most part, by an artificial intelligence. I think you have a right to know that before you trust a figure.',
    body: `    <h2>The person</h2>
    <p>
      My name is David González Diez. I built Hectareometer in 2017 for a simple reason: every
      summer the news said thousands of hectares had burned, and I could not picture how much
      that was. The first version did one thing: it drew
      <a href="/en/">a circle of N hectares on a map</a>. I still decide what gets built and what
      gets published, and I am responsible for what you read here.
    </p>

    <h2>The AI</h2>
    <p>
      Since 2026 I have worked with an AI agent: Claude, made by Anthropic. It does almost all
      the keyboard work. It writes <a href="/en/articles/">the articles</a> and page copy, finds
      and checks the data, codes the tools and translates into English. I tell it what to do,
      review the result and correct the course.
    </p>
    <p>
      I am saying this plainly so it does not look like anything else: <b>practically all the
      content on this site was written by an AI, not by me</b>.
    </p>

    <h2>How we try not to get things wrong</h2>
    <ul>
      <li>Figures are checked against sources before they are published. When a number is an
        estimate or sources disagree, the text says so.</li>
      <li>Sources are noted in <a href="${REPO_URL}" rel="noopener">the site's code, which is
        public</a>.</li>
      <li>Conversions are not "remembered" by the AI: the code calculates them with exact
        factors.</li>
      <li>Maps come from Google Maps and OpenStreetMap.</li>
      <li>Even so, an AI makes mistakes, and so do I. We have already corrected published
        errors, and it will happen again.</li>
    </ul>

    <h2>If you spot a mistake</h2>
    <p>
      Write to me at dgonzalezdiez [at] gmail.com. I review it myself.
    </p>`,
  },
};

function writeAboutPage(lang) {
  const ui = UI[lang];
  const a = ABOUT[lang];
  const other = lang === 'es' ? 'en' : 'es';
  const url = BASE_URL + aboutPath(lang);
  const crumbs = [
    { name: ui.siteName, url: BASE_URL + homePath(lang) },
    { name: a.crumb, url },
  ];
  const hreflang = LANGS.map(lg => `<link rel="alternate" hreflang="${lg}" href="${BASE_URL + aboutPath(lg)}">`)
    .concat(`<link rel="alternate" hreflang="x-default" href="${BASE_URL + aboutPath('es')}">`).join('\n');
  const jsonLd = JSON.stringify({
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'AboutPage',
        'name': a.h1,
        'description': a.description,
        'inLanguage': lang,
        'url': url,
        'about': { '@type': 'WebSite', 'name': ui.siteName, 'url': BASE_URL + homePath(lang) },
        'author': { '@type': 'Person', 'name': 'David González Diez' },
      },
      {
        '@type': 'BreadcrumbList',
        'itemListElement': crumbs.map((it, i) => ({ '@type': 'ListItem', 'position': i + 1, 'name': it.name, 'item': it.url })),
      },
    ],
  }, null, 2);
  const repl = {
    LANG: ui.htmlLang,
    BREADCRUMB: buildBreadcrumbHtml(crumbs, lang),
    HREFLANG: hreflang,
    CANONICAL: url,
    TITLE: escapeHtml(a.title),
    OG_TITLE: escapeHtml(a.h1),
    DESCRIPTION: escapeHtml(a.description),
    SITE_NAME: ui.siteName,
    OG_LOCALE: ui.ogLocale,
    JSON_LD: jsonLd,
    OG_IMAGE_TAGS: ogImageTags({ lang, slug: 'about' }),
    H1: escapeHtml(a.h1),
    INTRO: escapeHtml(a.sub),
    BODY: a.body,
    ...chromeFor(lang, 'acerca', `<a href="${aboutPath(other)}" hreflang="${other}">${ui.switchLabel}</a>`),
  };
  let out = TEMPLATE_ABOUT;
  Object.keys(repl).forEach(k => {
    out = out.split('{{' + k + '}}').join(repl[k]);
  });
  const dir = path.join(ROOT, aboutPath(lang).replace(/^\/+|\/+$/g, ''));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'index.html'), out);
  console.log(`generated ${aboutPath(lang)}`);
  return { lang, slug: lang === 'es' ? 'acerca-de' : 'about', path: aboutPath(lang), label: a.crumb, title: a.title };
}

function writeArticlesHub(lang) {
  const ui = UI[lang];
  const other = lang === 'es' ? 'en' : 'es';
  const articles = articlesForLang(lang);
  const crumbs = [
    { name: ui.siteName, url: BASE_URL + homePath(lang) },
    { name: ui.navArticles, url: BASE_URL + articlesHubPath(lang) },
  ];
  const repl = {
    LANG: ui.htmlLang,
    BREADCRUMB: buildBreadcrumbHtml(crumbs, lang),
    HREFLANG: buildHubHreflang(),
    LANG_SWITCH: `<a href="${articlesHubPath(other)}" hreflang="${other}">${ui.switchLabel}</a>`,
    CANONICAL: BASE_URL + articlesHubPath(lang),
    TITLE: escapeHtml(ui.hubTitle),
    OG_TITLE: escapeHtml(ui.hubH1),
    DESCRIPTION: escapeHtml(ui.hubDescription),
    SITE_NAME: ui.siteName,
    OG_LOCALE: ui.ogLocale,
    JSON_LD: buildHubJsonLd(lang, articles, crumbs),
    OG_IMAGE_TAGS: ogImageTags({ lang, slug: 'hub' }),
    H1: escapeHtml(ui.hubH1),
    INTRO: escapeHtml(ui.hubIntro),
    ARTICLE_CARDS: articles.map(a => buildArticleCard(a, lang)).join('\n'),
    HOME_URL: homePath(lang),
    NAV_MEASURE_URL: measurePath(lang),
    NAV_MEASURE_LABEL: ui.navMeasure,
    NAV_MEASUREDIST_URL: measureDistancePath(lang),
    NAV_MEASUREDIST_LABEL: ui.navMeasureDist,
    NAV_DIST_URL: distancesPath(lang),
    NAV_DIST_LABEL: ui.navDistances,
    NAV_LITERS_URL: litersPath(lang),
    NAV_LITERS_LABEL: ui.navLiters,
    NAV_KILOS_URL: kilosPath(lang),
    NAV_KILOS_LABEL: ui.navKilos,
    NAV_MONEY_URL: moneyPath(lang),
    NAV_MONEY_LABEL: ui.navMoney,
    NAV_CONVERTER_URL: converterPath(lang),
    NAV_CONVERTER_LABEL: ui.navConverter,
    NAV_ARTICLES_URL: articlesHubPath(lang),
    NAV_ARTICLES_LABEL: ui.navArticles,
    NAV_MENU_LABEL: ui.navMenu,
    ...chromeFor(lang, 'articulos', `<a href="${articlesHubPath(other)}" hreflang="${other}">${ui.switchLabel}</a>`),
  };
  let out = TEMPLATE_HUB;
  Object.keys(repl).forEach(k => {
    out = out.split('{{' + k + '}}').join(repl[k]);
  });
  const dir = path.join(ROOT, articlesHubPath(lang).replace(/^\/+|\/+$/g, ''));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'index.html'), out);
  console.log(`generated ${articlesHubPath(lang)}`);
  return { lang, slug: lang === 'es' ? 'articulos' : 'articles', path: articlesHubPath(lang), label: ui.navArticles, title: ui.hubTitle };
}

function render(page, template) {
  const ui = UI[page.lang];
  const isLiters = page.section === 'litros';
  const isKilos = page.section === 'kilos';
  const isDistances = page.section === 'distancias';
  const isMoney = page.section === 'dinero';
  // Editorial articles (any section) carry their own path and exist in one
  // language only: canonical = BASE_URL + path, hreflang es + x-default, and
  // the language switch points at the section's tool in the other language
  // (the home for hectares articles). Liters/kilos LANDINGS have no path and
  // use their own slug-family hreflang instead.
  const isArticle = !!page.path;
  const other = page.lang === 'es' ? 'en' : 'es';
  let canonical, hreflang, langSwitch;
  if (page.landingPath) {
    // Landings with a hand-picked URL (acres, places): no Article markup, no
    // date; hreflang to their sibling when there is one, else own language.
    canonical = BASE_URL + page.landingPath;
    if (page.alternates) {
      const xdef = page.alternates.es || page.alternates[page.lang];
      hreflang = Object.keys(page.alternates)
        .map(lg => `<link rel="alternate" hreflang="${lg}" href="${BASE_URL + page.alternates[lg]}">`)
        .concat(`<link rel="alternate" hreflang="x-default" href="${BASE_URL + xdef}">`)
        .join('\n');
      langSwitch = `<a href="${page.alternates[other]}" hreflang="${other}">${UI[page.lang].switchLabel}</a>`;
    } else {
      hreflang = [
        `<link rel="alternate" hreflang="${page.lang}" href="${canonical}">`,
        `<link rel="alternate" hreflang="x-default" href="${canonical}">`,
      ].join('\n');
      langSwitch = `<a href="${page.otherLangHref || homePath(other)}" hreflang="${other}">${UI[page.lang].switchLabel}</a>`;
    }
  } else if (isArticle && page.alternates) {
    // Bilingual editorial article: hreflang points each language at its
    // translation (x-default = Spanish); the switch jumps to the sibling.
    canonical = BASE_URL + page.path;
    hreflang = Object.keys(page.alternates)
      .map(lg => `<link rel="alternate" hreflang="${lg}" href="${BASE_URL + page.alternates[lg]}">`)
      .concat(`<link rel="alternate" hreflang="x-default" href="${BASE_URL + page.alternates.es}">`)
      .join('\n');
    langSwitch = `<a href="${page.alternates[other]}" hreflang="${other}">${UI[page.lang].switchLabel}</a>`;
  } else if (isArticle) {
    // Single-language editorial article (es-only): es + x-default, switch to
    // the section's tool (or home) in the other language.
    canonical = BASE_URL + page.path;
    hreflang = [
      `<link rel="alternate" hreflang="${page.lang}" href="${canonical}">`,
      `<link rel="alternate" hreflang="x-default" href="${canonical}">`,
    ].join('\n');
    const switchHref = isLiters ? litersPath(other) : isKilos ? kilosPath(other) : isDistances ? distancesPath(other) : isMoney ? moneyPath(other) : homePath(other);
    langSwitch = `<a href="${switchHref}" hreflang="${other}">${UI[page.lang].switchLabel}</a>`;
  } else if (isLiters) {
    canonical = literFullUrl(page.lang, page.key);
    hreflang = buildLiterHreflang(page.key);
    langSwitch = buildLiterLangSwitch(page.lang, page.key);
  } else if (isKilos) {
    canonical = kiloFullUrl(page.lang, page.key);
    hreflang = buildKiloHreflang(page.key);
    langSwitch = buildKiloLangSwitch(page.lang, page.key);
  } else if (isMoney) {
    canonical = moneyFullUrl(page.lang, page.key);
    hreflang = buildMoneyHreflang(page.key);
    langSwitch = buildMoneyLangSwitch(page.lang, page.key);
  } else {
    canonical = fullUrl(page.lang, page.key);
    hreflang = buildHreflang(page.key);
    langSwitch = buildLangSwitch(page.lang, page.key);
  }
  const crumbs = breadcrumbTrail(page, canonical);
  const repl = {
    LANG: ui.htmlLang,
    PAGE_LANG: page.lang,
    HREFLANG: hreflang,
    LANG_SWITCH: langSwitch,
    CANONICAL: canonical,
    TITLE: escapeHtml(page.title),
    OG_TITLE: escapeHtml(page.h1),
    DESCRIPTION: escapeHtml(page.description),
    SITE_NAME: ui.siteName,
    OG_LOCALE: ui.ogLocale,
    JSON_LD: buildJsonLd(page, canonical, crumbs),
    OG_IMAGE_TAGS: ogImageTags(page),
    MAP_PRELOAD: mapPreloadTag(page),
    MAP_PLACEHOLDER: mapPlaceholderImg(page),
    BREADCRUMB: buildBreadcrumbHtml(crumbs, page.lang),
    RELATED_ARTICLES_BLOCK: relatedArticlesBlock(page),
    HA: String(page.ha),
    L: String(page.l || ''),
    K: String(page.k || ''),
    DIST: String(page.dist || ''),
    DIST_UNIT: page.distUnit || '',
    DIST_OVERLAY_PRE: ui.distOverlayPre,
    DIST_OVERLAY_POST: ui.distOverlayPost,
    DIST_ARIA_UNIT: ui.distAriaUnit,
    DIST_UNIT_OPTIONS: ui.distUnitOptions,
    PRESET_EXTRA: page.presetExtra || '',
    LITER_TOOL_PRE: ui.literToolPre,
    LITER_UNIT_OPTIONS: ui.literUnitOptions,
    LITER_SEE: ui.literSee,
    LITER_ARIA_UNIT: ui.literAriaUnit,
    LITER_ARIA_DRAW: ui.literAriaDraw,
    LITER_DOWNLOAD: ui.literDownload,
    KILO_TOOL_PRE: ui.kiloToolPre,
    KILO_UNIT_OPTIONS: ui.kiloUnitOptions,
    KILO_ARIA_UNIT: ui.kiloAriaUnit,
    M: String(page.m || ''),
    MONEY_TOOL_PRE: ui.moneyToolPre,
    MONEY_ARIA_SCALE: ui.moneyAriaScale,
    MONEY_TIME_HEADING: ui.moneyTimeHeading,
    MONEY_OBJ_HEADING: ui.moneyObjHeading,
    OVERLAY_PRE: ui.overlayPre,
    OVERLAY_POST: ui.overlayPost,
    AREA_UNIT_SELECT: areaUnitSelectHtml(page.lang, page.unit || 'ha'),
    SHARE_CTA: ui.shareCta,
    SHARE_MORE: ui.shareMore,
    LABEL_LINK: ui.labelLink,
    LABEL_IFRAME: ui.labelIframe,
    LABEL_WIDTH: ui.labelWidth,
    LABEL_HEIGHT: ui.labelHeight,
    H1: page.h1Html || escapeHtml(page.h1),
    HERO_SUB: escapeHtml(page.sub || page.description || ''),
    LADDER: page.ladderOverride !== undefined ? page.ladderOverride : ladderHtml(page),
    ...chromeFor(page.lang, sectionOf(page), langSwitch),
    ARTICLE_DATE: isArticle ? articleDateHtml(page) : '',
    INTRO: page.intro,
    FAQ_BLOCK: faqBlockHtml(page),
    RELATED_HEADING: page.relatedHeading ? page.relatedHeading : isLiters ? ui.relatedHeadingLiters : isKilos ? ui.relatedHeadingKilos : isMoney ? ui.relatedHeadingMoney : isDistances ? ui.relatedHeadingDistances : ui.relatedHeading,
    RELATED_LINKS: page.relatedHtml ? page.relatedHtml : isLiters ? relatedLiterLinks(page.lang, page.key)
      : isKilos ? relatedKiloLinks(page.lang, page.key)
      : isMoney ? relatedMoneyLinks(page.lang, page.key, page.path)
      : isDistances ? relatedDistanceLinks(page.lang, page.path)
      : relatedLinks(page.lang, page.key),
    HOME_URL: homePath(page.lang),
    NAV_MEASURE_URL: measurePath(page.lang),
    NAV_MEASURE_LABEL: ui.navMeasure,
    NAV_MEASUREDIST_URL: measureDistancePath(page.lang),
    NAV_MEASUREDIST_LABEL: ui.navMeasureDist,
    NAV_DIST_URL: distancesPath(page.lang),
    NAV_DIST_LABEL: ui.navDistances,
    NAV_LITERS_URL: litersPath(page.lang),
    NAV_LITERS_LABEL: ui.navLiters,
    NAV_KILOS_URL: kilosPath(page.lang),
    NAV_KILOS_LABEL: ui.navKilos,
    NAV_MONEY_URL: moneyPath(page.lang),
    NAV_MONEY_LABEL: ui.navMoney,
    NAV_CONVERTER_URL: converterPath(page.lang),
    NAV_CONVERTER_LABEL: ui.navConverter,
    NAV_LENGTHCONV_URL: lengthConverterPath(page.lang),
    NAV_LENGTHCONV_LABEL: ui.navLengthConverter,
    NAV_ARTICLES_URL: articlesHubPath(page.lang),
    NAV_ARTICLES_LABEL: ui.navArticles,
    NAV_MENU_LABEL: ui.navMenu,
    BACK_TEXT: isLiters ? ui.backTextLiters : isKilos ? ui.backTextKilos : isMoney ? ui.backTextMoney : isDistances ? ui.backTextDistances : ui.backText,
  };
  let out = template || TEMPLATE;
  Object.keys(repl).forEach(k => {
    out = out.split('{{' + k + '}}').join(repl[k]);
  });
  return out;
}

// ---- sitemap <lastmod> ----------------------------------------------------
//
// A lastmod is only worth having if it is accurate: Google ignores the dates of
// sitemaps where every URL changes on every deploy. Two things would fake that
// here — regenerating rewrites all 100+ pages whether or not they changed, and
// publishing one article rewrites the related-articles block of dozens more.
// Neither is a reason to recrawl.
//
// So the date does not come from file mtimes or from git. Each URL gets a
// fingerprint of ITS OWN content (title, description, h1, intro, FAQ, the map
// preset) and the date only moves when that fingerprint moves. The fingerprints
// and their dates live in build/lastmod.json, which is committed: that file is
// the memory of when each URL last really changed. Delete it and the dates are
// re-seeded from git history, so it is recoverable, not precious.
const LASTMOD_PATH = path.join(__dirname, 'lastmod.json');

function buildDate() {
  return process.env.SITEMAP_DATE || new Date().toISOString().slice(0, 10);
}

function sha1(text) {
  return crypto.createHash('sha1').update(text).digest('hex').slice(0, 16);
}

function fileForPath(urlPath) {
  return path.posix.join(urlPath.replace(/^\//, ''), 'index.html');
}

// Generated pages are fingerprinted from the page object, which contains only
// their own content. Hand-maintained pages and the article hubs have no page
// object, so they are hashed from their HTML with the navbar and footer (the
// 21 lockstep copies) stripped out: editing the shared navigation must not look
// like 100 pages changed.
function contentFingerprint(page, file) {
  if (page) {
    return sha1(JSON.stringify([
      page.title, page.description, page.h1, page.intro, faqsFor(page),
      page.presetExtra || '', page.ha, page.l, page.k, page.dist, page.distUnit,
      // Only money landings carry m; appending it elsewhere would re-date every page.
      ...(page.m ? [page.m] : []),
    ]));
  }
  const html = fs.readFileSync(path.join(ROOT, file), 'utf8')
    .replace(/<nav[\s\S]*?<\/nav>/g, '')
    .replace(/<footer[\s\S]*?<\/footer>/g, '');
  return sha1(html);
}

function loadLastmodMemory() {
  try {
    return JSON.parse(fs.readFileSync(LASTMOD_PATH, 'utf8'));
  } catch (err) {
    return {};
  }
}

function git(command, fallback) {
  try {
    return execSync(command, { cwd: ROOT, maxBuffer: 128 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }).toString();
  } catch (err) {
    return fallback; // no git checkout (or no history): seeding falls back to today
  }
}

// Date of the last commit that touched each file, used ONLY to seed a URL the
// first time it shows up in the memory file.
let GIT_DATES = null;
function gitLastCommitDates() {
  if (GIT_DATES) return GIT_DATES;
  GIT_DATES = {};
  let date = null;
  git('git log --no-renames --date=short --format=@%cd --name-only', '').split('\n').forEach(line => {
    if (line.startsWith('@')) { date = line.slice(1).trim(); return; }
    const file = line.trim();
    if (file && date && !(file in GIT_DATES)) GIT_DATES[file] = date;
  });
  return GIT_DATES;
}

// Files with uncommitted changes are being deployed now, so their last commit
// date would be a lie: they seed as today.
let GIT_DIRTY = null;
function gitDirtyFiles() {
  if (GIT_DIRTY) return GIT_DIRTY;
  GIT_DIRTY = new Set(git('git status --porcelain', '').split('\n')
    .map(line => line.slice(3).trim())
    .filter(Boolean));
  return GIT_DIRTY;
}

// Every landing that carries its own URL (landingPath): acre landings now,
// place pages later. A function so lists defined further down are ready.
function LANDINGS_WITH_PATH() {
  return [].concat(ACRE_PAGES, SQFT_PAGES, PLACE_PAGES, FIRE_PAGES);
}

function writeSitemap() {
  const entries = [];
  const add = (urlPath, page) => entries.push({ urlPath, page });
  add('/');
  add('/en/');
  LANGS.forEach(lang => add(measurePath(lang)));
  LANGS.forEach(lang => add(measureDistancePath(lang)));
  LANGS.forEach(lang => add(distancesPath(lang)));
  LANGS.forEach(lang => add(litersPath(lang)));
  LANGS.forEach(lang => add(kilosPath(lang)));
  LANGS.forEach(lang => add(moneyPath(lang)));
  LANGS.forEach(lang => add(converterPath(lang)));
  LANGS.forEach(lang => add(lengthConverterPath(lang)));
  LANGS.forEach(lang => add(volumeConverterPath(lang)));
  LANGS.forEach(lang => add(articlesHubPath(lang)));
  LANGS.forEach(lang => add(aboutPath(lang)));
  LANGS.forEach(lang => KEYS.forEach(key => { if (pathFor(lang, key) === physicalPathFor(lang, key)) add(pathFor(lang, key), buildPage(lang, key)); }));
  LANGS.forEach(lang => LITER_QUANTITIES.forEach(l => add(literPathFor(lang, l), literPage(lang, l))));
  LANGS.forEach(lang => KILO_QUANTITIES.forEach(k => add(kiloPathFor(lang, k), kiloPage(lang, k))));
  LANGS.forEach(lang => MONEY_QUANTITIES.forEach(q => add(moneyPathFor(lang, q.m), moneyPage(lang, q.m))));
  ARTICLES.forEach(page => add(page.path, page));
  LITER_ARTICLES.forEach(page => add(page.path, page));
  DIST_ARTICLES.forEach(page => add(page.path, page));
  MONEY_ARTICLES.forEach(page => add(page.path, page));
  LANDINGS_WITH_PATH().forEach(page => add(page.landingPath, page));

  const remembered = loadLastmodMemory();
  const memory = {};
  const today = buildDate();
  const sectionHomes = new Set([].concat(...LANGS.map(lang => [
    measurePath(lang), measureDistancePath(lang), distancesPath(lang), litersPath(lang),
    kilosPath(lang), moneyPath(lang), converterPath(lang), lengthConverterPath(lang), volumeConverterPath(lang), articlesHubPath(lang),
  ])));
  let changed = 0;
  const warnings = [];

  const body = entries.map(({ urlPath, page }) => {
    const file = fileForPath(urlPath);
    const fingerprint = contentFingerprint(page, file);
    const before = remembered[urlPath];
    let lastmod;
    if (!before) {
      const seed = gitLastCommitDates()[file];
      lastmod = (!seed || gitDirtyFiles().has(file)) ? today : seed;
    } else if (before.fingerprint !== fingerprint) {
      lastmod = today;
      changed++;
    } else {
      lastmod = before.lastmod;
    }
    // Editorial articles date themselves: their `modified` is what the Article
    // JSON-LD publishes, so the sitemap says exactly the same thing. If the copy
    // changed and nobody bumped it, say so instead of drifting silently.
    if (page && page.path && page.modified) {
      if (before && before.fingerprint !== fingerprint && page.modified !== today) {
        warnings.push(`${urlPath}: el contenido ha cambiado pero modified sigue en ${page.modified}`);
      }
      lastmod = page.modified;
    }
    memory[urlPath] = { fingerprint, lastmod };
    const priority = (urlPath === '/' || urlPath === '/en/') ? '1.0'
      : sectionHomes.has(urlPath) ? '0.9' : '0.8';
    return `  <url>\n    <loc>${BASE_URL}${urlPath}</loc>\n    <lastmod>${lastmod}</lastmod>\n    <changefreq>monthly</changefreq>\n    <priority>${priority}</priority>\n  </url>`;
  }).join('\n');

  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</urlset>\n`;
  fs.writeFileSync(path.join(ROOT, 'sitemap.xml'), xml);
  fs.writeFileSync(LASTMOD_PATH, JSON.stringify(memory, null, 2) + '\n');
  const seeded = entries.filter(e => !remembered[e.urlPath]).length;
  console.log(`sitemap.xml written with ${entries.length} URLs`
    + (seeded ? ` (${seeded} lastmod sembrados desde git)` : '')
    + (changed ? ` · ${changed} con contenido nuevo → ${today}` : ' · sin cambios de contenido'));
  warnings.forEach(w => console.log(`  ⚠ ${w}`));
}

function main() {
  const manifest = [];
  LANGS.forEach(lang => {
    KEYS.forEach(key => {
      const page = buildPage(lang, key);
      const slug = slugFor(lang, key);
      const dir = lang === 'es' ? path.join(ROOT, slug) : path.join(ROOT, 'en', slug);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'index.html'), render(page));
      manifest.push({ lang, slug, path: physicalPathFor(lang, key), label: page.linkLabel, title: page.title });
      console.log(`generated ${physicalPathFor(lang, key)}`);
    });
  });
  LANGS.forEach(lang => {
    LITER_QUANTITIES.forEach(l => {
      const page = literPage(lang, l);
      const slug = literSlugFor(lang, l);
      const dir = lang === 'es' ? path.join(ROOT, slug) : path.join(ROOT, 'en', slug);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'index.html'), render(page, TEMPLATE_LITROS));
      manifest.push({ lang, slug, path: literPathFor(lang, l), label: page.linkLabel, title: page.title });
      console.log(`generated ${literPathFor(lang, l)}`);
    });
  });
  LANGS.forEach(lang => {
    KILO_QUANTITIES.forEach(k => {
      const page = kiloPage(lang, k);
      const slug = kiloSlugFor(lang, k);
      const dir = lang === 'es' ? path.join(ROOT, slug) : path.join(ROOT, 'en', slug);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'index.html'), render(page, TEMPLATE_KILOS));
      manifest.push({ lang, slug, path: kiloPathFor(lang, k), label: page.linkLabel, title: page.title });
      console.log(`generated ${kiloPathFor(lang, k)}`);
    });
  });
  LANGS.forEach(lang => {
    MONEY_QUANTITIES.forEach(q => {
      const page = moneyPage(lang, q.m);
      const dir = path.join(ROOT, moneyPathFor(lang, q.m).replace(/^\/+|\/+$/g, ''));
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'index.html'), render(page, TEMPLATE_DINERO));
      manifest.push({ lang, slug: q[lang], path: moneyPathFor(lang, q.m), label: page.linkLabel, title: page.title });
      console.log(`generated ${moneyPathFor(lang, q.m)}`);
    });
  });
  ARTICLES.forEach(page => {
    // Derive the output dir from the path so en articles land under en/.
    const dir = path.join(ROOT, page.path.replace(/^\/+|\/+$/g, ''));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.html'), render(page));
    manifest.push({ lang: page.lang, slug: page.slug, path: page.path, label: page.linkLabel, title: page.title });
    console.log(`generated ${page.path}`);
  });
  LITER_ARTICLES.forEach(page => {
    // Derive the output dir from the path so en articles land under en/.
    const dir = path.join(ROOT, page.path.replace(/^\/+|\/+$/g, ''));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.html'), render(page, TEMPLATE_LITROS));
    manifest.push({ lang: page.lang, slug: page.slug, path: page.path, label: page.linkLabel, title: page.title });
    console.log(`generated ${page.path}`);
  });
  DIST_ARTICLES.forEach(page => {
    const dir = path.join(ROOT, page.path.replace(/^\/+|\/+$/g, ''));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.html'), render(page, TEMPLATE_DISTANCIAS));
    manifest.push({ lang: page.lang, slug: page.slug, path: page.path, label: page.linkLabel, title: page.title });
    console.log(`generated ${page.path}`);
  });
  MONEY_ARTICLES.forEach(page => {
    const dir = path.join(ROOT, page.path.replace(/^\/+|\/+$/g, ''));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.html'), render(page, TEMPLATE_DINERO));
    manifest.push({ lang: page.lang, slug: page.slug, path: page.path, label: page.linkLabel, title: page.title });
    console.log(`generated ${page.path}`);
  });
  LANDINGS_WITH_PATH().forEach(page => {
    const dir = path.join(ROOT, page.landingPath.replace(/^\/+|\/+$/g, ''));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.html'), render(page));
    manifest.push({ lang: page.lang, slug: page.slug, path: page.landingPath, label: page.linkLabel, title: page.title });
    console.log(`generated ${page.landingPath}`);
  });
  LANGS.forEach(lang => manifest.push(writeArticlesHub(lang)));
  LANGS.forEach(lang => manifest.push(writeVolumeConverter(lang)));
  LANGS.forEach(lang => manifest.push(writeAboutPage(lang)));
  fs.writeFileSync(path.join(__dirname, 'pages.json'), JSON.stringify(manifest, null, 2));
  writeSitemap();
  console.log(`\n${manifest.length} pages generated (${LANGS.length} languages × (${KEYS.length} keys + ${LITER_QUANTITIES.length} liter + ${KILO_QUANTITIES.length} kilo + ${MONEY_QUANTITIES.length} money amounts) + ${ARTICLES.length + LITER_ARTICLES.length + DIST_ARTICLES.length + MONEY_ARTICLES.length} articles + ${LANGS.length} article hubs).`);
}

if (require.main === module) main();

function ladderFor(lang, ha) {
  return ladderHtml({ lang, ha, key: String(ha) });
}

module.exports = { areaUnitSelectHtml, LANGS, KEYS, BASE_URL, pathFor, slugFor, buildPage, chromeFor, ladderFor, ogTargets, UI, ICONS, lensesBlockHtml, shareBlockHtml, headerHtml, footerHtml, headCommon };

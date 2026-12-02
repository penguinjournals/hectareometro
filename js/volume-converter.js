// Volume converter (/litros-a-galones/ and /en/liters-to-gallons/): converts
// an amount in any volume unit to all the other units. Loads together with
// volume-converter-data.js and hectareas-utils.js (getUrlParameter,
// autoGrowInput, share-link updaters). There is NO map here, so there is no
// initMap callback: the page wiring runs on document.ready, and only if the
// page has the #volume-value input. Mirrors js/length-converter.js.
//
// The builders (convertVolume, buildVolumeRows) are pure and take the language
// explicitly, so build/generate.js can require() this file without jQuery or
// a browser.

function volumeUnitById(id) {
  for (var i = 0; i < VOLUME_UNITS.length; i++) {
    if (VOLUME_UNITS[i].id === id) {
      return VOLUME_UNITS[i];
    }
  }
  return null;
}

function convertVolume(value, fromId, toId) {
  return value * volumeUnitById(fromId).l / volumeUnitById(toId).l;
}

// Same rounding rule as the other converters: about 5 significant figures.
// The ceiling is 13 decimals instead of 8 because of the cubic hectometre:
// 1 ml is 0.000000000001 hm³, and it must not print as a bare 0.
function volumeDecimals(v) {
  if (v <= 0) {
    return 0;
  }
  if (v >= 100000) {
    return 0;
  }
  if (v >= 1) {
    return Math.max(0, 5 - (Math.floor(Math.log10(v)) + 1));
  }
  var leadingZeros = -Math.floor(Math.log10(v)) - 1;
  return Math.min(13, 4 + leadingZeros);
}

function volumeFmt(v, lang) {
  var decimals = volumeDecimals(v);
  return v.toLocaleString(lang === 'en' ? 'en-GB' : 'es-ES', {
    minimumFractionDigits: 0,
    maximumFractionDigits: decimals
  });
}

// Rows of the results table: the amount expressed in every unit except the one
// it was typed in, largest unit first. Returns
// [{ id, symbol, label, valueText }].
function buildVolumeRows(value, fromId, lang) {
  var rows = [];
  for (var i = 0; i < VOLUME_UNITS.length; i++) {
    var unit = VOLUME_UNITS[i];
    if (unit.id === fromId) {
      continue;
    }
    var converted = value * volumeUnitById(fromId).l / unit.l;
    var name = Math.abs(converted - 1) < 1e-9 ? unit[lang].one : unit[lang].many;
    rows.push({
      id: unit.id,
      symbol: unit[lang].symbol,
      label: name,
      valueText: volumeFmt(converted, lang)
    });
  }
  return rows;
}

// Lets build/generate.js reuse the builders for the pages' copy.
if (typeof module !== 'undefined' && module.exports) {
  var volumeData = require('./volume-converter-data.js');
  VOLUME_UNITS = volumeData.VOLUME_UNITS;
  module.exports = {
    VOLUME_UNITS: VOLUME_UNITS,
    volumeUnitById: volumeUnitById,
    convertVolume: convertVolume,
    volumeDecimals: volumeDecimals,
    volumeFmt: volumeFmt,
    buildVolumeRows: buildVolumeRows
  };
}

// ---------------------------------------------------------------------------
// Page wiring (browser only from here on).
// ---------------------------------------------------------------------------

var VOLUME_STRINGS = {
  es: {
    shareText: function(n, unitName) {
      return '¿Cuánto son ' + n + ' ' + unitName + ' en galones, litros o metros cúbicos?';
    },
    shareDefault: 'Convierte litros, galones, metros cúbicos, pintas y más'
  },
  en: {
    shareText: function(n, unitName) {
      return 'How much is ' + n + ' ' + unitName + ' in litres, gallons or cubic metres?';
    },
    shareDefault: 'Convert litres, gallons, cubic metres, pints and more'
  }
};

// Accepts comma decimals ("1,5"); returns null for empty/invalid/non-positive.
function parseVolumeValue(value) {
  var v = parseFloat(String(value).replace(',', '.'));
  return (isNaN(v) || v <= 0) ? null : v;
}

if (typeof $ !== 'undefined') {
  var volumeLang = (typeof PAGE_LANG !== 'undefined' && PAGE_LANG === 'en') ? 'en' : 'es';

  // Defaults answer the query that brings the traffic: 1 litre in gallons on
  // es, 1 US gallon in litres on en.
  var baseVolumeAmount = 1;
  var baseVolumeUnit = volumeLang === 'en' ? 'gal' : 'l';

  // hectareas-utils.js reads the global baseUrl when building share links, so
  // it must point at this page (per language).
  var baseUrl = volumeLang === 'en'
    ? 'https://hectareometro.com/en/liters-to-gallons/'
    : 'https://hectareometro.com/litros-a-galones/';

  var volumeI18n = function() {
    return VOLUME_STRINGS[volumeLang];
  };

  // URL scheme: ?l=<amount in the chosen unit>&u=<unit id>, the same `l`/`u`
  // pair the liters tool uses (and the same ids for l, gal and hm3).
  var initializeVolumeParametersIfSet = function() {
    var paramAmount = getUrlParameter('l');
    var paramUnit = getUrlParameter('u');
    if (paramUnit != undefined && volumeUnitById(paramUnit)) {
      baseVolumeUnit = paramUnit;
    }
    if (paramAmount != undefined && parseVolumeValue(paramAmount) !== null) {
      // Keep the value exactly as typed in the URL, so a shared ?l=1,5 shows
      // "1,5" on the Spanish page instead of "1.5". refreshVolumeResults() re-parses it
      // (comma decimals included), so nothing downstream cares.
      baseVolumeAmount = paramAmount;
    }
  };

  var volumeShareParams = function() {
    return { l: $('#volume-value').val(), u: $('#volume-unit').val() };
  };

  var generateVolumeSharingButtons = function() {
    var params = volumeShareParams();
    var shareUrl = baseUrl + '?' + jQuery.param(params);
    var unit = volumeUnitById(params.u);
    var shareText = volumeI18n().shareText(params.l, unit ? unit[volumeLang].many : params.u);
    updateWhatsappShareLink(shareUrl, shareText);
    updateTwitterShareLink(shareUrl, shareText);
    updateFacebookShareLink(shareUrl, shareText);
    updateUrlShareLink(shareUrl);
  };

  var refreshVolumeResults = function() {
    var value = parseVolumeValue($('#volume-value').val());
    var fromId = $('#volume-unit').val();
    var $tbody = $('#volume-results tbody');
    if (value === null || !volumeUnitById(fromId)) {
      $tbody.empty();
      return;
    }
    var html = buildVolumeRows(value, fromId, volumeLang).map(function(row) {
      return '<tr><td class="conv-result-value"><b>' + row.valueText + '</b> ' + row.symbol + '</td><td>' + row.label + '</td></tr>';
    }).join('');
    $tbody.html(html);
  };

  $(document).ready(function() {
    if (!$('#volume-value').length) {
      return;
    }
    initializeVolumeParametersIfSet();
    $('#volume-value').val(baseVolumeAmount);
    $('#volume-unit').val(baseVolumeUnit);
    autoGrowInput('#volume-value');
    var onInputChange = function() {
      refreshVolumeResults();
      generateVolumeSharingButtons();
    };
    $('#volume-value').keyup(onInputChange);
    $('#volume-unit').change(onInputChange);
    updateWhatsappShareLink(baseUrl, volumeI18n().shareDefault);
    updateTwitterShareLink(baseUrl, volumeI18n().shareDefault);
    updateFacebookShareLink(baseUrl, volumeI18n().shareDefault);
    updateUrlShareLink(baseUrl);
    refreshVolumeResults();
    generateVolumeSharingButtons();
  });
}

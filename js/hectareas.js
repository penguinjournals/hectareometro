var map;
var mapLatitude = 43.3086485;
var mapLongitude = -1.9667056;
var circle;
var mapCenter;
var radius;
var zoomLevel = 12;
var baseHectareas = 1000;
// Amount as typed and its unit (#hectareas-unit: ha|acre|mi2|km2|ft2|m2).
// Everything drawn is in hectares; baseHectareas is derived from these two.
var baseAmount = null;
var baseUnit = 'ha';
var iframeWidth = 400;
var iframeHeight = 400;
// Shared links open the home in the page's own language (the English pages
// used to send people to the Spanish home).
var baseUrl = (typeof SITE_LANG !== 'undefined' && SITE_LANG === 'en') ? 'https://hectareometro.com/en/' : 'https://hectareometro.com/';
var iframeBaseUrl = 'https://hectareometro.com/iframe.html';
var facebookName = 'Comprueba lo que ocupa una hectárea en el mundo real.';
var facebookDescription = 'Nunca te has preguntado a qué equivalen las hectáreas que arden en un incendio cuando lo escuchas en las noticias. Aquí podrás comprobarlo sobre un mapa que podrás mover hasta un sitio que conozcas.';
var facebookCaption = 'Las hectáreas están muy bien, pero entenderlas es aún mejor.';

function initMap() {
  if (typeof PRESET_HECTAREAS !== 'undefined' && PRESET_HECTAREAS) {
    baseHectareas = PRESET_HECTAREAS;
  }
  if (typeof PRESET_ZOOM !== 'undefined' && PRESET_ZOOM) {
    zoomLevel = PRESET_ZOOM;
  }
  if (typeof PRESET_LAT !== 'undefined' && typeof PRESET_LON !== 'undefined') {
    mapLatitude = PRESET_LAT;
    mapLongitude = PRESET_LON;
  }
  // Landings in another unit (e.g. /en/5-acres/) preset the amount as typed.
  if (typeof PRESET_UNIT !== 'undefined' && PRESET_UNIT && areaUnitM2(PRESET_UNIT)
      && typeof PRESET_AMOUNT !== 'undefined') {
    baseUnit = PRESET_UNIT;
    baseAmount = PRESET_AMOUNT;
  }
  initializeParametersIfSet();
  // A shared link wins over the preset: ?ha= (hectares) or ?a=&u= (any unit).
  var paramHa = getUrlParameter('ha');
  var paramA = getUrlParameter('a');
  var paramU = getUrlParameter('u');
  if (paramHa !== undefined && parseAreaAmount(paramHa) !== null) {
    baseUnit = 'ha';
    baseAmount = paramHa;
  } else if (paramA !== undefined && paramU !== undefined && areaUnitM2(paramU) && parseAreaAmount(paramA) !== null) {
    baseUnit = paramU;
    baseAmount = paramA;
  }
  if (baseAmount === null) {
    baseAmount = baseHectareas;
  }
  baseHectareas = toHectares(baseAmount, baseUnit) || baseHectareas;
  $('#hectareas').val(baseAmount);
  $('#hectareas-unit').val(baseUnit);
  autoGrowInput('#hectareas');
  updateEquivalences(baseHectareas, baseUnit);
  $('#iframe-share-width').val(iframeWidth);
  $('#iframe-share-height').val(iframeHeight);
  mapCenter = new google.maps.LatLng(mapLatitude, mapLongitude);
  radius = getRadiusInMetersFromHectareas(baseHectareas);
  map = new google.maps.Map(document.getElementById('map'), {
    'zoom': zoomLevel,
    'center': mapCenter,
    'mapTypeId': google.maps.MapTypeId.ROADMAP
  });
  mapPlaceholderReady(map);
  trackMap(map);
  drawCircle(map,radius,mapCenter);
  map.addListener('center_changed', function(){
    drawCircle(map,radius,mapCenter);
    generateSocialNetworkSharingButtons();
  });
  map.addListener('zoom_changed', function(){
    drawCircle(map,radius,mapCenter)
    generateSocialNetworkSharingButtons();
  });
  var onAmountChange = function() {
    var previousRadius = radius;
    baseUnit = currentAreaUnit();
    baseHectareas = toHectares($('#hectareas').val(), baseUnit) || 0;
    iframeWidth = $('#iframe-share-width').val();
    iframeHeight = $('#iframe-share-height').val();
    radius = getRadiusInMetersFromHectareas(baseHectareas);
    updateEquivalences(baseHectareas, baseUnit);
    drawCircle(map,radius,mapCenter);
    if (radius !== previousRadius) {
      fitCircleIfOverflow(map, circle);
    }
    generateSocialNetworkSharingButtons();
  };
  $('.customizable-parameter').keyup(onAmountChange);
  $('#hectareas-unit').change(onAmountChange);
  var defaultShareText = i18n().shareDefault;
  updateWhatsappShareLink(baseUrl,defaultShareText);
  updateTwitterShareLink(baseUrl,defaultShareText);
  updateFacebookShareLink(baseUrl,defaultShareText);
  updateUrlShareLink(baseUrl);
  var emptyParameters = '';
  updateIframeShare(emptyParameters,iframeWidth,iframeHeight);
};

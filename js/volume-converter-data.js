// Data for the volume converter (/litros-a-galones/ and /en/liters-to-gallons/):
// every unit the converter understands, with its exact factor to litres.
// Loaded as a browser global by the tool pages AND require()-able from
// build/generate.js (see the export at the bottom), so the numbers live in
// exactly one place. Mirrors js/length-converter-data.js.
//
// These are the EXACT legal definitions; the liters tool (js/liters-data.js)
// keeps its own rounded gallon for the pictograms, where six figures are
// plenty.
// - US liquid gallon = 231 cubic inches = 3.785411784 L exactly (the inch is
//   25.4 mm since 1959). US pint = 1/8 gal, US fluid ounce = 1/128 gal.
// - Imperial gallon = 4.54609 L exactly (UK Weights and Measures Act 1985).
//   Imperial pint = 1/8 gal, imperial fluid ounce = 1/160 gal.
// - Oil barrel = 42 US gallons = 158.987294928 L.
// https://en.wikipedia.org/wiki/Gallon · https://en.wikipedia.org/wiki/Barrel_(unit)
// https://www.nist.gov/pml/owm/metric-si/unit-conversion

// Descending by size: this is the order of the results table.
var VOLUME_UNITS = [
  {
    id: 'hm3', l: 1e9,
    es: { one: 'hectómetro cúbico', many: 'hectómetros cúbicos', symbol: 'hm³' },
    en: { one: 'cubic hectometre', many: 'cubic hectometres', symbol: 'hm³' }
  },
  {
    id: 'm3', l: 1000,
    es: { one: 'metro cúbico', many: 'metros cúbicos', symbol: 'm³' },
    en: { one: 'cubic metre', many: 'cubic metres', symbol: 'm³' }
  },
  {
    id: 'bbl', l: 158.987294928,
    es: { one: 'barril de petróleo', many: 'barriles de petróleo', symbol: 'bbl' },
    en: { one: 'oil barrel', many: 'oil barrels', symbol: 'bbl' }
  },
  {
    id: 'galuk', l: 4.54609,
    es: { one: 'galón imperial (Reino Unido)', many: 'galones imperiales (Reino Unido)', symbol: 'gal imp' },
    en: { one: 'imperial gallon (UK)', many: 'imperial gallons (UK)', symbol: 'imp gal' }
  },
  {
    id: 'gal', l: 3.785411784,
    es: { one: 'galón de EE. UU.', many: 'galones de EE. UU.', symbol: 'gal' },
    en: { one: 'US gallon', many: 'US gallons', symbol: 'gal' }
  },
  {
    id: 'l', l: 1,
    es: { one: 'litro', many: 'litros', symbol: 'l' },
    en: { one: 'litre', many: 'litres', symbol: 'L' }
  },
  {
    id: 'ptuk', l: 0.56826125,
    es: { one: 'pinta imperial (Reino Unido)', many: 'pintas imperiales (Reino Unido)', symbol: 'pt imp' },
    en: { one: 'imperial pint (UK)', many: 'imperial pints (UK)', symbol: 'imp pt' }
  },
  {
    id: 'pt', l: 0.473176473,
    es: { one: 'pinta de EE. UU.', many: 'pintas de EE. UU.', symbol: 'pt' },
    en: { one: 'US pint', many: 'US pints', symbol: 'pt' }
  },
  {
    id: 'floz', l: 0.0295735295625,
    es: { one: 'onza líquida de EE. UU.', many: 'onzas líquidas de EE. UU.', symbol: 'fl oz' },
    en: { one: 'US fluid ounce', many: 'US fluid ounces', symbol: 'fl oz' }
  },
  {
    id: 'flozuk', l: 0.0284130625,
    es: { one: 'onza líquida imperial', many: 'onzas líquidas imperiales', symbol: 'fl oz imp' },
    en: { one: 'imperial fluid ounce', many: 'imperial fluid ounces', symbol: 'imp fl oz' }
  },
  {
    id: 'ml', l: 0.001,
    es: { one: 'mililitro', many: 'mililitros', symbol: 'ml' },
    en: { one: 'millilitre', many: 'millilitres', symbol: 'mL' }
  }
];

// Lets build/generate.js reuse these constants for the pages' copy.
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    VOLUME_UNITS: VOLUME_UNITS
  };
}

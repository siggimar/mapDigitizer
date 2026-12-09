# Borpunkt-digitalisering – regler

- Ren JavaScript (ES-moduler), HTML og CSS. Ingen byggesteg, ingen npm-avhengigheter i appen.
- Alle biblioteker ligger i `/lib` med låst versjon (se `lib/VERSIONS.txt`). Ingen CDN ved kjøring.
- Brukergrensesnittet er på norsk bokmål. Kode og kommentarer på engelsk.
- Kort og konsis kode med korte enlinjes kommentarer. Bygg videre på det som finnes; ikke skriv om ting som virker.
- Tall: godta både komma og punktum ved inntasting (`num()` i `js/state.js`), vis med desimalkomma (`fmt()`).
- Borpunkt-ID sorteres naturlig (B2 før B10) overalt der rekkefølge betyr noe (`natCmp`).
- Konfigurerbare lister ligger i `config/*.json` (lag, metoder, stoppkoder, materialer).
- Prosjektformatet har `schemaVersion`; endringer krever en migrering i `MIGRATIONS` (`js/project.js`).

## Testing

- Ikke start en lokal webserver på denne maskinen (den kjører GeoFeLa). Testene serverer filene via Playwright-ruting til `https://bpdig.test/` (`tests/harness.js`), eller kjøres mot GitHub Pages.
- Playwright brukes bare som testverktøy utenfor appen (aldri i `/lib` eller som avhengighet).
- `node tests/e2e-workflow.js` (hele arbeidsflyten), `node tests/e2e-boreholes.js` (dybder, lag, hurtigmodus, innliming, eksport).

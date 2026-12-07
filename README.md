# Smart Fridge – mobilappen

Smart Fridge är en mobilanpassad PWA för lager, recept, veckoplanering och inköpslista. Den är byggd för telefoner och kan installeras från webbläsaren. Med Firebase aktiverat synkas data mellan inloggade enheter; lokal lagring används som cache och reserv.

## Lägg upp appen (görs en gång)

Android kräver en säker adress (https) för att installera en sådan här app. Själva
appfilerna läggs därför på en gratis webbplats. **Dina varor skickas aldrig dit**,
de ingår inte i webbpubliceringen. Ladda inte upp `fridge-seed.json` dit.

Alternativ GitHub Pages:
1. Skapa ett gratis konto på github.com och välj New repository (Public), till exempel `kyl`.
2. Dra in alla filer i den här mappen (Add file > Upload files) och tryck Commit.
3. Settings > Pages > Deploy from a branch > `main` / `(root)` > Save.
4. Efter någon minut finns appen på `https://DITTANVÄNDARNAMN.github.io/kyl/`.

(Netlify Drop eller Cloudflare Pages fungerar på samma sätt: ladda upp mappen.)

## På telefonen
1. Öppna adressen i Chrome.
2. Chrome-menyn (tre prickar) > Installera app / Lägg till på startskärmen.
3. Skicka `fridge-seed.json` till telefonen (mejl, Google Drive eller USB).
4. Öppna appen > menyn (tre prickar) > Importera från fil > välj `fridge-seed.json`.

## Använda
- **+ / −** ändrar antal. Det går att ångra i sex sekunder.
- Välj **Kyl**, **Frys** eller **Skafferi** högst upp. Varorna kan dessutom sorteras på hyllplats/zon.
- Tryck på en varas namn för att ändra namn, antal, förvaringsplats, hyllplats eller anteckning, eller ta bort den.
- **+ Ny vara** lägger till. Ett antal på 0 visas som "Slut" och hamnar under filtret Slut.
- **Skanna** öppnar kameraskannern. Skanna en matstreckkod eller skriv in koden manuellt. Produktnamn hämtas från Open Food Facts när det finns där; kontrollera uppgifterna och välj förvaringsplats/hyllplats innan du sparar.
- Menyn: säkerhetskopia, Excel-export (CSV), import och "Håll skärmen tänd".

## Recept och inköpslista
- Fliken **Recept** visar om varje ingrediens finns i kylen (Finns, Slut eller Saknas). Tryck på ett recept för detaljer.
- **Välj** ett eller flera recept. Fliken **Inköpslista** samlar det som saknas, summerar mängder och sorterar per kategori.
- Jämförelsen gäller om varan finns, inte hur mycket. Matgrädde "2,5 dl" jämförs alltså inte mot hur mycket du har.
- Appen kopplar bara ingrediens och vara automatiskt när namnen är identiska. Annars visas "Saknas": tryck **Koppla**,
  välj varan i kylen, och kopplingen sparas. Där kan du också välja "Alltid hemma" (salt, vatten).
- **Lägg avbockade i kylen** lägger det du köpt i kylen (frysvaror i Frys, torrvaror i Skafferi, resten i Övrigt) så att det försvinner från listan.
- **Dela / kopiera listan** skickar listan till valfri app, till exempel Meddelanden.
- Nya recept läggs till med **+ Nytt recept**. Skriv en ingrediens per rad (Ingrediens | Mängd | Kategori) eller klistra in kolumnerna från Excel.
- Kategorier som ger fin sortering: Kött & Fågel, Grönsaker, Frukt, Mejeri, Frysvaror, Torrvaror, Konserver, Såser, Smaksättare, Buljong & Fond.

## Vad kan jag laga nu?
- Under **Recept** finns filtren **Kan lagas nu** (allt finns eller är alltid hemma) och **Saknar 1–2** (minst saknade först).
- Jämförelsen gäller som tidigare om varan finns, inte mängden.

## Veckomeny
- Fliken **Vecka** visar måndag–söndag. Bläddra med ‹ ›, tryck **Idag** för att hoppa tillbaka.
- **+ Planera måltid** (eller **Planera** på ett receptkort) lägger ett recept eller en egen måltid ("Rester", "Restaurang") på en dag. Varje recept visar om allt finns.
- **Lägg veckans recept på inköpslistan** väljer veckans kommande recept, så samlas det som saknas under Inköpslista.

## Egna varor på inköpslistan
- Skriv en vara överst under **Inköpslista**. Valfri mängd: `Mjölk | 2 l`.
- Varor som är slut i kylen har en 🛒-knapp som lägger dem på listan.
- **Lägg avbockade i kylen** flyttar både receptvaror och egna varor till kylen (egna varor som 1 st på plats Övrigt, eller +1 om varan redan finns).
- Veckomeny och egna varor synkas via Firebase som övrigt. Den kompletta JSON-säkerhetskopian innehåller varor, recept, receptkopplingar, valda recept, avbockningar, veckomeny, egna inköpsvaror och inställningen för att hålla skärmen tänd.
- Nya JSON-backuper använder formatversion 3. Importen validerar filen före återställning och visar en sammanfattning innan befintliga uppgifter ersätts. Äldre backup- och seedfiler kan fortfarande importeras, men äldre format innehåller inte veckomeny eller egna inköpsvaror.
- Vid återställning i Firebase bevaras posternas ID:n och Firestore-skrivningar delas upp i batchar. Om en nätverks- eller behörighetsmiss inträffar under en större återställning kan redan genomförda batchar behöva återställas från samma backup.

## Tester
Logiken (matchning, mängder, veckodatum) ligger i `logic.js` och testas med `node --test tests/*.test.js`.

## Importfiler
- `fridge-seed.json`: varor, recept och kopplingar. Importerar de datatyper som finns i filen.
- `recipes-seed.json`: bara recept och kopplingar. Använd den om du redan ändrat antal i appen, så rörs inga varor.
- Äldre data: varor som tidigare hade zonen `Frys` eller `Skafferi` visas automatiskt under motsvarande förvaringsplats. De behöver inte läggas in igen.
- Streckkod: kameraskanning kräver en webbläsare med `BarcodeDetector`, kameraåtkomst och HTTPS. Om kameraskanning inte stöds kan streckkoden skrivas manuellt. Produktuppslagningen kräver internet och använder Open Food Facts; databasen innehåller inte alla produkter.

## Viktigt
- Datan finns bara på telefonen. Spara en säkerhetskopia (JSON) ibland, appen påminner efter 14 dagar.
- Rensas webbläsarens data för sidan försvinner varorna. Återställ då från säkerhetskopian.
- Uppdatera appen genom att ladda upp nya filer på samma ställe. Telefonen hämtar dem när den är online.

## Delad lista mellan flera enheter (Firebase)

Utan inställningar körs appen bara lokalt. Med Firebase delas varor, recept, receptval och inköpslista mellan alla som
har ett konto, till exempel telefonen hemma och en telefon på jobbet. Ändringar syns direkt, och appen fungerar
offline och skickar ändringarna när den är online igen. Antal ändras som skillnader, så två personer som tar samma
vara samtidigt räknas båda. Datan lagras hos Google (Firebase). Gratisnivån (Spark) är mer än tillräcklig för två personer,
men kontrollera gärna aktuella gränser i konsolen.

### Uppsättning (görs en gång, cirka 10 minuter)
1. Gå till console.firebase.google.com, välj **Add project**, ge det ett namn (till exempel `smart-fridge`) och stäng av Google Analytics.
2. **Build > Firestore Database > Create database**. Välj en europeisk plats och starta i **production mode**.
3. **Build > Authentication > Get started > Email/Password > Enable**. Gå sedan till fliken **Users > Add user** och skapa ett konto för er båda (e-post + lösenord).
   Under Settings > User actions kan du stänga av "Enable create (sign-up)" om alternativet finns, så att ingen kan skapa nya konton.
4. **Firestore Database > Rules**. Klistra in innehållet i `firestore.rules`, byt ut de två e-postadresserna mot era (små bokstäver) och tryck **Publish**.
   Det är de här reglerna som skyddar datan, eftersom appens adress är offentlig.
5. **Project settings (kugghjulet) > General > Your apps > Web (</>)**. Registrera en app och kopiera `apiKey`, `authDomain`, `projectId` och `appId`
   till filen `firebase-config.js`. Värdena är inte hemliga.
6. Ladda upp de uppdaterade filerna på GitHub (samma ställe som tidigare). Lägg också till `DITTANVÄNDARNAMN.github.io` under
   Authentication > Settings > Authorized domains.
7. Öppna appen på telefonen och telefonen och logga in. Första gången på en enhet som redan har lokal data frågar appen om den ska laddas upp till molnet.
   Annars importerar du `fridge-seed.json`.

Menynamnen i Firebase kan skilja sig något från beskrivningen ovan.

### Bra att veta
- Första starten på varje enhet kräver internet, eftersom Firebase-biblioteken hämtas då. Därefter startar appen även offline.
- Logga ut finns i menyn. Säkerhetskopior (JSON) fungerar fortfarande om du vill ha en egen kopia.
- Slutar du använda molnet, töm fälten i `firebase-config.js` så körs appen lokalt igen (med den lokala kopia som finns på enheten).


## Receptimport

Under fliken **Recept** kan du importera recept från inklistrad text eller en webbadress. Textimporten försöker känna igen rubriker för ingredienser och tillagning. URL-importen läser i första hand Schema.org `Recipe` i JSON-LD. Importerade uppgifter öppnas i det vanliga receptformuläret så att namn, ingredienser och instruktioner kan granskas och ändras innan sparning.

URL-import görs direkt från webbläsaren. Vissa webbplatser blockerar sådana anrop med CORS eller kräver JavaScript/inloggning. I de fallen visas ett begripligt fel och recepttexten kan klistras in manuellt. Ingen extern proxy används.


### Anslutningsstatus
- Efter inloggning kontrollerar appen serverkontakt med läsningar från Firestore för varor och recept.
- Lokal cache kan visas medan serverkontakten kontrolleras. Statusen visar då "väntar på molnet" i stället för att antyda att appen fortfarande loggar in.
- Vid återanslutning görs en ny serverkontroll.

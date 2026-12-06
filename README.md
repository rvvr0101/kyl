# Smart Fridge – surfplatteappen

En liten app som körs helt på surfplattan. Varorna sparas i surfplattans egen databas,
så den fungerar utan dator, utan internet och utan konto.

## Lägg upp appen (görs en gång)

Android kräver en säker adress (https) för att installera en sådan här app. Själva
appfilerna läggs därför på en gratis webbplats. **Dina varor skickas aldrig dit**,
de finns bara på surfplattan. Ladda inte upp `fridge-seed.json` dit.

Alternativ GitHub Pages:
1. Skapa ett gratis konto på github.com och välj New repository (Public), till exempel `kyl`.
2. Dra in alla filer i den här mappen (Add file > Upload files) och tryck Commit.
3. Settings > Pages > Deploy from a branch > `main` / `(root)` > Save.
4. Efter någon minut finns appen på `https://DITTANVÄNDARNAMN.github.io/kyl/`.

(Netlify Drop eller Cloudflare Pages fungerar på samma sätt: ladda upp mappen.)

## På surfplattan
1. Öppna adressen i Chrome.
2. Chrome-menyn (tre prickar) > Installera app / Lägg till på startskärmen.
3. Skicka `fridge-seed.json` till surfplattan (mejl, Google Drive eller USB).
4. Öppna appen > menyn (tre prickar) > Importera från fil > välj `fridge-seed.json`.

## Använda
- **+ / −** ändrar antal. Det går att ångra i sex sekunder.
- Tryck på en varas namn för att ändra namn, antal, plats eller anteckning, eller ta bort den.
- **+ Ny vara** lägger till. Ett antal på 0 visas som "Slut" och hamnar under filtret Slut.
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

## Importfiler
- `fridge-seed.json`: varor, recept och kopplingar. Ersätter det som finns.
- `recipes-seed.json`: bara recept och kopplingar. Använd den om du redan ändrat antal i appen, så rörs inga varor.
- Frys och skafferi: lägg varorna med plats Frys eller Skafferi, så börjar ingredienser som Kycklingfilé matchas.

## Viktigt
- Datan finns bara på surfplattan. Spara en säkerhetskopia (JSON) ibland, appen påminner efter 14 dagar.
- Rensas webbläsarens data för sidan försvinner varorna. Återställ då från säkerhetskopian.
- Uppdatera appen genom att ladda upp nya filer på samma ställe. Surfplattan hämtar dem när den är online.

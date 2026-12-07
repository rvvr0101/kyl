const test = require('node:test');
const assert = require('node:assert/strict');
const RecipeImport = require('../recipe-import.js');

test('tolkar receptnamn, ingredienser och instruktioner från svensk text', () => {
  const result = RecipeImport.parseText(`\nKrämig kycklingpasta\n\nIngredienser:\n- 300 g kycklingfilé\n- 2 dl grädde\n- 1 st gul lök\n\nGör så här:\n1. Skär kycklingen i bitar.\n2. Stek och tillsätt grädden.`);
  assert.equal(result.name, 'Krämig kycklingpasta');
  assert.equal(result.ingredients.length, 3);
  assert.deepEqual(result.ingredients[0], { name: 'kycklingfilé', amount: '300 g', category: '' });
  assert.match(result.instructions, /Stek och tillsätt grädden/);
});

test('accepterar rader med pipe-separerade ingrediensfält', () => {
  const result = RecipeImport.parseText('Pannkakor\nIngredienser:\nMjöl | 2 dl | Torrvaror\nMjölk | 5 dl | Mejeri');
  assert.deepEqual(result.ingredients[0], { name: 'Mjöl', amount: '2 dl', category: 'Torrvaror' });
});

test('ger tydligt fel när ingredienser saknas', () => {
  assert.throws(() => RecipeImport.parseText('En titel\nEn kort introduktion.'), /inga ingredienser/i);
});

test('läser Recipe från Schema.org JSON-LD', () => {
  const html = `<script type="application/ld+json">{"@context":"https://schema.org","@type":"Recipe","name":"Tomatsoppa","recipeIngredient":["2 dl grädde","400 g tomater"],"recipeInstructions":[{"@type":"HowToStep","text":"Koka tomaterna."}]}</script>`;
  const result = RecipeImport.fromJsonLd(html);
  assert.equal(result.name, 'Tomatsoppa');
  assert.equal(result.ingredients.length, 2);
  assert.equal(result.ingredients[0].amount, '2 dl');
  assert.equal(result.instructions, 'Koka tomaterna.');
});

test('stöder @graph med flera objekt', () => {
  const html = `<script type="application/ld+json">{"@graph":[{"@type":"WebPage","name":"Sida"},{"@type":"Recipe","name":"Sallad","recipeIngredient":["1 st gurka"]}]}</script>`;
  assert.equal(RecipeImport.fromJsonLd(html).name, 'Sallad');
});

test('validerar URL och blockerar lokala adresser', () => {
  assert.equal(RecipeImport.validateUrl('https://example.com/recept'), 'https://example.com/recept');
  assert.throws(() => RecipeImport.validateUrl('javascript:alert(1)'), /http- och https/i);
  assert.throws(() => RecipeImport.validateUrl('http://192.168.1.10/'), /Lokala nätverksadresser/i);
});


test('importerar portioner och tider från svensk recepttext', () => {
  const result = RecipeImport.parseText(`Linssoppa
Portioner: 4
Förberedelsetid: 10 min
Tillagningstid: 25 min
Ingredienser:
2 dl linser
Gör så här:
Koka linserna.`);
  assert.equal(result.servings, '4');
  assert.equal(result.prepTime, '10 min');
  assert.equal(result.cookTime, '25 min');
});

test('importerar portionsantal, ISO-tider och säker bildlänk från Recipe JSON-LD', () => {
  const html = `<script type="application/ld+json">{"@type":"Recipe","name":"Ugnslax","recipeYield":"4 portioner","prepTime":"PT15M","cookTime":"PT25M","image":{"url":"https://example.com/lax.jpg"},"recipeIngredient":["500 g lax"],"recipeInstructions":["Tillaga i ugnen."]}</script>`;
  const result = RecipeImport.fromJsonLd(html);
  assert.equal(result.servings, '4 portioner');
  assert.equal(result.prepTime, '15 min');
  assert.equal(result.cookTime, '25 min');
  assert.equal(result.image, 'https://example.com/lax.jpg');
});

test('avvisar osäkra bildprotokoll', () => {
  assert.equal(RecipeImport.imageUrl('javascript:alert(1)'), '');
  assert.equal(RecipeImport.imageUrl('https://example.com/photo.jpg'), 'https://example.com/photo.jpg');
});

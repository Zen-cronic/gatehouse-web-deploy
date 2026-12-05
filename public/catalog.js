import { catalogIds } from './catalog-ids.js';
export const catalog = [
  {
    title: 'Side A, Side B',
    art: 'record',
    category: 'Music',
    venue: 'Dufferin Listening Room',
    area: 'Brockton Village',
    date: '2026-12-11',
    start: '19:30',
    end: '22:30',
    price: 1800,
    description:
      'Two selectors trade sides of their favourite records, from library jazz to dub. Pull up a chair for the first side or stay for the whole session.',
  },
  {
    title: 'Small Press Saturday',
    art: 'press',
    category: 'Print',
    venue: 'Wallace Print Room',
    area: 'Junction Triangle',
    date: '2026-12-12',
    start: '11:00',
    end: '16:00',
    price: 0,
    description:
      'Browse short-run zines, artist books and risograph prints. Local publishers will have new editions on the tables all afternoon.',
  },
  {
    title: 'Afterimage: Short Films',
    art: 'film',
    category: 'Film',
    venue: 'Sterling Screening Room',
    area: 'Roncesvalles',
    date: '2026-12-12',
    start: '20:00',
    end: '22:00',
    price: 1400,
    description:
      'An evening of short films made on 16 mm. Stay after the screening for a conversation about shooting, cutting and projecting on film.',
  },
  {
    title: 'Cut Paper Workshop',
    art: 'paper',
    category: 'Workshops',
    venue: 'Gerrard Paper Studio',
    area: 'East Chinatown',
    date: '2026-12-13',
    start: '13:00',
    end: '15:00',
    price: 2400,
    description:
      'Cut and fold a single sheet into a small artist book. Paper, tools and a worktable are included. Beginners are welcome.',
  },
  {
    title: 'Wheel Throwing After Work',
    art: 'clay',
    category: 'Workshops',
    venue: 'Riverside Clay Room',
    area: 'Leslieville',
    date: '2026-12-17',
    start: '18:30',
    end: '20:30',
    price: 3200,
    capacity: 12,
    description:
      'Learn to centre clay and throw a small bowl on the wheel. Clay, tools and one firing are included. The studio will let you know when your bowl is ready to pick up.',
  },
  {
    title: 'Kensington Supper Club',
    art: 'supper',
    category: 'Food',
    venue: 'Augusta Table House',
    area: 'Kensington Market',
    date: '2026-12-18',
    start: '19:00',
    end: '21:30',
    price: 4600,
    capacity: 28,
    description:
      'Share a three-course dinner around one long table, with winter citrus, handmade pasta and olive oil cake. A vegetarian menu is available.',
  },
  {
    title: 'Winter Sky at the Beach',
    art: 'stars',
    category: 'Outdoors',
    venue: 'Ashbridges Bay Lookout',
    area: 'The Beaches',
    date: '2026-12-19',
    start: '17:30',
    end: '19:00',
    price: 0,
    capacity: 85,
    description:
      'Look for Jupiter and winter constellations through shared telescopes by the lake. Dress for the wind and bring a warm drink. The viewing depends on clear skies.',
  },
  {
    title: 'Sunday Salsa Social',
    art: 'dance',
    category: 'Music',
    venue: 'College Street Dance Loft',
    area: 'Little Italy',
    date: '2026-12-20',
    start: '17:00',
    end: '20:00',
    price: 1600,
    capacity: 60,
    description:
      'Start with a 30-minute salsa lesson, then stay to dance to records from across Latin America and the Caribbean. Beginners and solo dancers are welcome.',
  },
];

const metadataById = new Map(
  catalog
    .filter((record) => catalogIds[record.art])
    .map((record) => [catalogIds[record.art], record]),
);
export const catalogFor = (event) => metadataById.get(event.id) || {};

// Art direction for the preview's original run of identically titled open houses.
// A direct link resolves the same cover as the event list, regardless of sort order.
const studioCovers = new Map([
  ['46fd52e8-9920-465e-afec-db73a3952135', 'studio-letterpress'],
  ['0615c449-a7b9-4b2d-a055-4af37b3e1b43', 'studio-darkroom'],
  ['896de2c1-723c-4dfb-bd04-34a972766da4', 'studio-ceramics'],
  ['a60f8e83-8b99-4833-a740-c07479f20b57', 'studio-weaving'],
  ['60251cfb-6b41-4bc8-8b5e-2d5751769ef5', 'studio-jewellery'],
  ['4ebf9018-b211-447a-92b4-9d699b8b5b7e', 'studio-stained-glass'],
  ['41b6580d-07f1-4aed-b10c-f24f3d77d1a2', 'studio-drawing'],
  ['fb7fd468-3847-48d8-8d64-dadd15b37fda', 'studio-bookbinding'],
  ['3a745353-ed62-4e20-af87-83be0fb8c82d', 'studio-textile-dyeing'],
  ['851ab695-ab46-4a48-b059-838de938330e', 'studio-screen-print'],
  ['4990c89c-d320-4839-95ca-67c5f826096b', 'studio-woodworking'],
  ['cf6f0503-ad87-4665-ad48-7cc045c339fd', 'studio-print-room'],
  ['0f133aae-80c5-4711-84a6-b5720ad651f5', 'studio-ceramics'],
  ['63e98191-636a-43a8-8ae6-39b396b5e8b3', 'studio-screen-print'],
  ['144d4bbb-27eb-46e2-a31e-45d69b91344b', 'studio-print-room'],
  ['c9975beb-cc63-44af-aa29-16494bb35552', 'studio-weaving'],
  ['883701c4-1895-48a1-be9c-829f306538dd', 'studio-print-room'],
]);

export function posterArtFor(event) {
  // Deploy copy: a try-out "Studio open house" created on this host has no
  // listed id, so it gets the print-room studio cover instead of the stripes.
  return catalogFor(event).art ?? (event.cover_url ? undefined
    : studioCovers.get(event.id) ?? (event.title === 'Studio open house' ? 'studio-print-room' : undefined));
}

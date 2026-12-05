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
// Deploy copy: the sample workspace's try-out event gets the studio door poster.
const sampleEvent = { art: 'door', venue: 'Gatehouse Studio', category: 'Workshops' };
export const catalogFor = (event) =>
  metadataById.get(event.id) || (event?.title === 'Studio open house' ? sampleEvent : {});

// Business details + the offer catalogue. Prices here are the source of truth:
// the browser only sends an offer id, never an amount.

const BUSINESS = {
  name: process.env.BUSINESS_NAME || 'Kipkirui Data Solutions',
  shortName: process.env.BUSINESS_SHORT_NAME || 'Kipkirui Data',
  till: process.env.MPESA_TILL_NUMBER || '1796741',
  support: process.env.SUPPORT_PHONE || '0714562135',
};

const CATEGORIES = [
  { id: 'data', label: 'Data', note: 'Bingwa data deals' },
  { id: 'minutes', label: 'Minutes', note: 'Buy many times a day' },
  { id: 'tunukiwa', label: 'Tunukiwa', note: 'Buy many times a day' },
];

// window: [startHour, endHour) in Kenya time (EAT). Outside it the offer can't be bought.
const MIDNIGHT_TO_7PM = [0, 19];

const OFFERS = [
  // Data deals
  { id: 'd-1gb-55', cat: 'data', title: '1GB', price: 55, validity: 'Till midnight' },
  { id: 'd-2gb-100', cat: 'data', title: '2GB', price: 100, validity: '24 hours', window: MIDNIGHT_TO_7PM },
  { id: 'd-250mb-20', cat: 'data', title: '250MB', price: 20, validity: '24 hours', window: MIDNIGHT_TO_7PM },
  { id: 'd-750mb-50', cat: 'data', title: '750MB', price: 50, validity: '24 hours' },
  { id: 'd-1gb-19', cat: 'data', title: '1GB', price: 19, validity: '1 hour', window: MIDNIGHT_TO_7PM },
  { id: 'd-1-5gb-49', cat: 'data', title: '1.5GB', price: 49, validity: '3 hours', window: MIDNIGHT_TO_7PM },

  // Minutes
  { id: 'm-20-10', cat: 'minutes', title: '20 mins', price: 10, validity: '1 hour' },
  { id: 'm-45-22', cat: 'minutes', title: '45 mins', price: 22, validity: '3 hours' },
  { id: 'm-48-24', cat: 'minutes', title: '48 mins', price: 24, validity: 'Till midnight' },
  { id: 'm-60-51', cat: 'minutes', title: '60 mins', price: 51, validity: 'Till midnight' },
  { id: 'm-250-205', cat: 'minutes', title: '250 mins', price: 205, validity: '7 days' },
  { id: 'm-250-220', cat: 'minutes', title: '250 mins', price: 220, validity: '7 days' },
  { id: 'm-1250-1000', cat: 'minutes', title: '1,250 mins', price: 1000, validity: '30 days' },

  // Tunukiwa data
  { id: 't-1gb-23', cat: 'tunukiwa', title: '1GB', price: 23, validity: '1 hour', note: '11PM – 7PM' },
  { id: 't-250mb-wa-25', cat: 'tunukiwa', title: '250MB', extra: '+ Free WhatsApp', price: 25, validity: '24 hours' },
  { id: 't-750mb-wa-56', cat: 'tunukiwa', title: '750MB', extra: '+ Free WhatsApp', price: 56, validity: '24 hours' },
  { id: 't-1-5gb-88', cat: 'tunukiwa', title: '1.5GB', price: 88, validity: 'Till midnight' },
];

function kenyaHour(date = new Date()) {
  return Number(
    new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Nairobi', hour: '2-digit', hour12: false }).format(date)
  ) % 24;
}

function isAvailable(offer, date = new Date()) {
  if (!offer.window) return true;
  const [start, end] = offer.window;
  const h = kenyaHour(date);
  return start <= end ? h >= start && h < end : h >= start || h < end;
}

function findOffer(id) {
  return OFFERS.find((o) => o.id === id) || null;
}

module.exports = { BUSINESS, CATEGORIES, OFFERS, findOffer, isAvailable };

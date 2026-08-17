const STRINGS = {
  ru: {
    'list.title': 'Квартиры',
    'list.sort.commute': 'По времени в пути',
    'list.sort.price': 'По цене',
    'list.sort.date': 'По дате',
    'listing.new': 'новое',
    'listing.approx': 'примерное расположение',
    'listing.gone': 'снято',
    'listing.walk': 'пешком',
    'listing.transfer': 'пересадка',
    'listing.min': 'мин',
    'filters.priceMax': 'Цена до',
    'filters.rooms': 'Комнаты',
    'filters.rebuild': 'Пересобрать ссылки',
    'actions.like': 'Нравится',
    'actions.hide': 'Скрыть',
    'actions.openIdealista': 'Открыть на idealista'
  }
  // en/es reserved — add locales here, same keys
};

const locale = 'ru';

export function t(key) {
  return STRINGS[locale]?.[key] ?? key;
}

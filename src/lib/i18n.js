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
    'listing.noCommute': 'маршрут не рассчитан',
    'listing.showRoute': 'Показать маршрут',
    'list.empty': 'Пока пусто',
    'list.showHidden': 'Показывать скрытые',
    'list.sortLabel': 'Сортировка',
    'filters.title': 'Фильтры поиска',
    'filters.priceMax': 'Цена до',
    'filters.rooms': 'Комнаты',
    'filters.rooms.studio': 'Студия',
    'filters.rebuild': 'Пересобрать ссылки',
    'filters.urls': 'Ссылки поиска',
    'filters.error': 'Не получилось обновить фильтры',
    'actions.like': 'Нравится',
    'ai.review': 'AI-обзор',
    'ai.update': 'Обновить AI-обзор',
    'ai.details': 'подробнее',
    'ai.failed': 'Обзор не удался',
    'ai.profileTitle': 'Профиль для AI-обзора',
    'ai.profileSave': 'Сохранить профиль',
    'ai.profileSaved': 'Сохранено',
    'ai.running': '🤖 Смотрю объявление…',
    'ai.takesTime': 'до 2 минут',
    'ai.eta': 'обычно 1–2 мин',
    'ai.stage.read': 'Читаю объявление…',
    'ai.stage.photos': 'Разглядываю фото…',
    'ai.stage.compare': 'Сверяю фото с описанием…',
    'ai.stage.verdict': 'Формулирую вердикт…',
    'actions.likeOnIdealista': 'Открыть на idealista — лайк там, синк подтянет',
    'actions.hide': 'Скрыть',
    'actions.unhide': 'Вернуть',
    'actions.openIdealista': 'Открыть на idealista'
  }
  // en/es reserved — add locales here, same keys
};

const locale = 'ru';

export function t(key) {
  return STRINGS[locale]?.[key] ?? key;
}

/** Full strings map for the current (or given) locale — served to the web client. */
export function getStrings(loc = locale) {
  return STRINGS[loc] ?? STRINGS.ru;
}

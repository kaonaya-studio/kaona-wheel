import type { StudioRow } from "./i18nStudio.ts";

/** Settings texts for the accent colour row and the startup section (15 languages, same order as STUDIO_LOCALE_ORDER). */
export const SETTINGS_ROWS: Record<string, StudioRow> = {
  "acc.title": ["Accent color", "Couleur d'accent", "Color de acento", "Akzentfarbe", "Colore d'accento", "Cor de destaque", "Accentkleur", "Kolor akcentu", "Vurgu rengi", "Цвет акцента", "لون التمييز", "Accentfärg", "アクセントカラー", "강조 색상", "强调色"],
  "acc.default": ["Current", "Actuelle", "Actual", "Aktuell", "Attuale", "Atual", "Huidige", "Obecny", "Geçerli", "Текущий", "الحالي", "Nuvarande", "現在の色", "현재 색상", "当前"],
  "acc.blue": ["Blue", "Bleu", "Azul", "Blau", "Blu", "Azul", "Blauw", "Niebieski", "Mavi", "Синий", "أزرق", "Blå", "ブルー", "파랑", "蓝色"],
  "acc.cyan": ["Cyan", "Cyan", "Cian", "Cyan", "Ciano", "Ciano", "Cyaan", "Cyjan", "Camgöbeği", "Голубой", "سماوي", "Cyan", "シアン", "청록", "青色"],
  "acc.violet": ["Violet", "Violet", "Violeta", "Violett", "Viola", "Violeta", "Violet", "Fiolet", "Mor", "Фиолетовый", "بنفسجي", "Violett", "バイオレット", "보라", "紫色"],
  "acc.pink": ["Pink", "Rose", "Rosa", "Pink", "Rosa", "Rosa", "Roze", "Różowy", "Pembe", "Розовый", "وردي", "Rosa", "ピンク", "분홍", "粉色"],
  "acc.red": ["Red", "Rouge", "Rojo", "Rot", "Rosso", "Vermelho", "Rood", "Czerwony", "Kırmızı", "Красный", "أحمر", "Röd", "レッド", "빨강", "红色"],
  "acc.orange": ["Orange", "Orange", "Naranja", "Orange", "Arancione", "Laranja", "Oranje", "Pomarańczowy", "Turuncu", "Оранжевый", "برتقالي", "Orange", "オレンジ", "주황", "橙色"],
  "acc.amber": ["Amber", "Ambre", "Ámbar", "Bernstein", "Ambra", "Âmbar", "Amber", "Bursztynowy", "Kehribar", "Янтарный", "كهرماني", "Bärnsten", "アンバー", "호박색", "琥珀色"],
  "acc.silver": ["Silver", "Argent", "Plata", "Silber", "Argento", "Prata", "Zilver", "Srebrny", "Gümüş", "Серебряный", "فضي", "Silver", "シルバー", "은색", "银色"],
  "startup.title": ["Startup", "Démarrage", "Inicio", "Start", "Avvio", "Inicialização", "Opstarten", "Uruchamianie", "Başlangıç", "Запуск", "بدء التشغيل", "Start", "起動", "시작", "启动"],
};

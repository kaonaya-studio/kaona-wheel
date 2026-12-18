import type { SupportedLocale } from "../types/wheel";
import { PROFILE_ROWS } from "./i18nStudioProfiles.ts";
import { MACRO_ROWS } from "./i18nStudioMacros.ts";
import { SETTINGS_ROWS } from "./i18nStudioSettings.ts";
import { SCREEN_ROWS } from "./i18nStudioScreens.ts";

/**
 * Studio texts that used to be hard-coded or missing outside French/English:
 * wheel editor (direction badges, gesture presets, page tabs), settings (themes,
 * skins, ring layouts), profile templates and macro studio.
 *
 * Each row lists the text in the 15 languages of the suite, always in the order of
 * STUDIO_LOCALE_ORDER. `t()` and `tp()` use these rows when a key has no entry in
 * their own dictionaries; scripts/check-ui-i18n.mts checks that no row is incomplete.
 * Placeholders are written {0}, {1}; no emoji.
 */
export const STUDIO_LOCALE_ORDER: readonly SupportedLocale[] = [
  "en", "fr", "es", "de", "it", "pt", "nl", "pl", "tr", "ru", "ar", "sv", "ja", "ko", "zh",
];

export type StudioRow = readonly string[];

const EDITOR_ROWS: Record<string, StudioRow> = {
  // Direction badges around the preview wheel and on the four direction cards.
  "studio.dirUp": ["UP", "HAUT", "ARRIBA", "OBEN", "SU", "CIMA", "OMHOOG", "GÓRA", "YUKARI", "ВВЕРХ", "أعلى", "UPP", "上", "위", "上"],
  "studio.dirRight": ["RIGHT", "DROITE", "DERECHA", "RECHTS", "DESTRA", "DIREITA", "RECHTS", "PRAWO", "SAĞ", "ВПРАВО", "يمين", "HÖGER", "右", "오른쪽", "右"],
  "studio.dirDown": ["DOWN", "BAS", "ABAJO", "UNTEN", "GIÙ", "BAIXO", "OMLAAG", "DÓŁ", "AŞAĞI", "ВНИЗ", "أسفل", "NED", "下", "아래", "下"],
  "studio.dirLeft": ["LEFT", "GAUCHE", "IZQUIERDA", "LINKS", "SINISTRA", "ESQUERDA", "LINKS", "LEWO", "SOL", "ВЛЕВО", "يسار", "VÄNSTER", "左", "왼쪽", "左"],

  // Thumb gesture presets.
  "studio.presetBluetooth": ["Bluetooth & Apps", "Bluetooth & Apps", "Bluetooth y apps", "Bluetooth & Apps", "Bluetooth e app", "Bluetooth e apps", "Bluetooth & apps", "Bluetooth i aplikacje", "Bluetooth ve uygulamalar", "Bluetooth и приложения", "بلوتوث والتطبيقات", "Bluetooth & appar", "Bluetoothとアプリ", "블루투스 및 앱", "蓝牙与应用"],
  "studio.presetApps": ["Apps & Scenes", "Apps & Scènes", "Apps y escenas", "Apps & Szenen", "App e scene", "Apps e cenas", "Apps & scènes", "Aplikacje i sceny", "Uygulamalar ve sahneler", "Приложения и сцены", "التطبيقات والمشاهد", "Appar & scener", "アプリとシーン", "앱 및 장면", "应用与场景"],
  "studio.presetDesktops": ["Desktops", "Bureaux", "Escritorios", "Desktops", "Desktop", "Áreas de trabalho", "Bureaubladen", "Pulpity", "Masaüstleri", "Рабочие столы", "أسطح المكتب", "Skrivbord", "デスクトップ", "데스크톱", "桌面"],
  "studio.presetSnap": ["Snap Layouts", "Dispositions Snap", "Diseños Snap", "Snap-Layouts", "Layout Snap", "Layouts Snap", "Snap-indelingen", "Układy Snap", "Snap düzenleri", "Раскладки Snap", "تخطيطات Snap", "Snap-layouter", "スナップレイアウト", "스냅 레이아웃", "贴靠布局"],
  "studio.presetAudio": ["Audio & Mixer", "Audio & Mixeur", "Audio y mezclador", "Audio & Mixer", "Audio e mixer", "Áudio e mixer", "Audio & mixer", "Audio i mikser", "Ses ve karıştırıcı", "Звук и микшер", "الصوت والمازج", "Ljud & mixer", "オーディオとミキサー", "오디오 및 믹서", "音频与混音器"],
  "studio.presetTools": ["Windows & Tools", "Fenêtres & outils", "Ventanas y herramientas", "Fenster & Tools", "Finestre e strumenti", "Janelas e ferramentas", "Vensters & tools", "Okna i narzędzia", "Pencereler ve araçlar", "Окна и инструменты", "النوافذ والأدوات", "Fönster & verktyg", "ウィンドウとツール", "창 및 도구", "窗口与工具"],

  // Ring page tab: {0} = page number, {1} = number of tiles.
  "studio.pageTab": ["Page {0} ({1})", "Page {0} ({1})", "Página {0} ({1})", "Seite {0} ({1})", "Pagina {0} ({1})", "Página {0} ({1})", "Pagina {0} ({1})", "Strona {0} ({1})", "Sayfa {0} ({1})", "Страница {0} ({1})", "الصفحة {0} ({1})", "Sida {0} ({1})", "ページ {0}（{1}）", "페이지 {0} ({1})", "第 {0} 页（{1}）"],

  // Existing panel keys that had no translation outside de/es/fr.
  "editor.searchCatalog": ["Search actions, system controls, window snap, media…", "Rechercher une action, contrôle système, fenêtre, média…", "Buscar acciones, controles del sistema, ventanas, multimedia…", "Aktionen, Systemsteuerung, Fensteranordnung, Medien suchen…", "Cerca azioni, controlli di sistema, finestre, media…", "Pesquisar ações, controles do sistema, janelas, mídia…", "Zoek acties, systeembediening, vensters, media…", "Szukaj akcji, sterowania systemem, okien, multimediów…", "Eylem, sistem denetimi, pencere, medya ara…", "Поиск действий, системных функций, окон, медиа…", "ابحث عن إجراء أو عنصر تحكم بالنظام أو نافذة أو وسائط…", "Sök åtgärder, systemkontroller, fönster, media…", "アクション、システム操作、ウィンドウ、メディアを検索…", "동작, 시스템 제어, 창, 미디어 검색…", "搜索操作、系统控制、窗口、媒体…"],
  "wheel.swapHint": ["Drag tiles directly on the wheel or list to swap positions", "Glissez les tuiles directement sur la roue ou dans la liste pour les réorganiser", "Arrastra celdas directamente en la rueda o la lista para reordenarlas", "Kacheln direkt auf dem Rad oder in der Liste per Drag & Drop tauschen", "Trascina le tessere direttamente sulla ruota o nell'elenco per scambiarle", "Arraste os blocos direto na roda ou na lista para trocar a posição", "Sleep tegels direct op het wiel of in de lijst om ze te verwisselen", "Przeciągaj kafelki bezpośrednio na kole lub na liście, aby zamienić ich miejsca", "Konumlarını değiştirmek için kutucukları doğrudan tekerlek veya liste üzerinde sürükleyin", "Перетаскивайте плитки прямо на колесо или в список, чтобы поменять их местами", "اسحب البلاطات مباشرة على العجلة أو في القائمة لتبديل مواضعها", "Dra brickor direkt på hjulet eller i listan för att byta plats", "タイルをホイール上またはリスト内で直接ドラッグして並べ替えます", "타일을 휠이나 목록에서 직접 끌어 위치를 바꿀 수 있습니다", "直接在轮盘或列表中拖动图块即可交换位置"],

  // Theme names and descriptions.
  "theme.glass.name": ["Kaona Glass", "Verre Kaona", "Cristal Kaona", "Kaona Glas", "Vetro Kaona", "Vidro Kaona", "Kaona Glas", "Szkło Kaona", "Kaona Cam", "Стекло Kaona", "زجاج Kaona", "Kaona-glas", "Kaonaグラス", "Kaona 글라스", "Kaona 玻璃"],
  "theme.glass.desc": ["Boreal teal & frosted dark glass", "Turquoise boréal & verre dépoli", "Turquesa boreal y cristal esmerilado oscuro", "Boreales Türkis & dunkles Milchglas", "Turchese boreale e vetro satinato scuro", "Turquesa boreal e vidro fosco escuro", "Boreaal turkoois & donker matglas", "Borealny turkus i ciemne matowe szkło", "Kuzey turkuazı ve koyu buzlu cam", "Северная бирюза и тёмное матовое стекло", "فيروزي شمالي وزجاج داكن مصنفر", "Boreal turkos & mörkt frostat glas", "ボレアルティールと曇りガラスのダーク", "북극 청록과 서리 낀 어두운 유리", "极光青绿与深色磨砂玻璃"],
  "theme.amber.name": ["Amber Gold", "Or Ambré", "Oro ámbar", "Bernsteingold", "Oro ambra", "Ouro âmbar", "Ambergoud", "Bursztynowe złoto", "Kehribar Altın", "Янтарное золото", "ذهب كهرماني", "Bärnstensguld", "アンバーゴールド", "앰버 골드", "琥珀金"],
  "theme.amber.desc": ["Warm analog amber glow", "Lueur ambrée chaude, esprit argentique", "Cálido resplandor ámbar analógico", "Warmes analoges Bernsteinglühen", "Calda luce ambra in stile analogico", "Brilho âmbar quente analógico", "Warme analoge amberglans", "Ciepły, analogowy bursztynowy blask", "Sıcak analog kehribar parıltı", "Тёплое аналоговое янтарное свечение", "وهج كهرماني دافئ بطابع تناظري", "Varm analog bärnstensglöd", "温かなアナログ調のアンバーの輝き", "따뜻한 아날로그 앰버 빛", "温暖的模拟胶片琥珀光"],
  "theme.oled.name": ["Pure OLED Black", "OLED Noir Absolu", "Negro OLED puro", "Reines OLED-Schwarz", "Nero OLED puro", "Preto OLED puro", "Puur OLED-zwart", "Czysta czerń OLED", "Saf OLED Siyahı", "Чистый чёрный OLED", "أسود OLED نقي", "Rent OLED-svart", "ピュアOLEDブラック", "순수 OLED 블랙", "纯黑 OLED"],
  "theme.oled.desc": ["True #000000 contrast", "Contraste pur #000000", "Contraste puro #000000", "Echter Kontrast mit #000000", "Contrasto puro #000000", "Contraste puro #000000", "Zuiver contrast met #000000", "Czysty kontrast #000000", "Saf #000000 kontrast", "Чистый контраст #000000", "تباين نقي #000000", "Äkta kontrast med #000000", "純粋な #000000 のコントラスト", "순수 #000000 대비", "纯 #000000 对比度"],
  "theme.violet.name": ["Amethyst Violet", "Violet Améthyste", "Violeta amatista", "Amethystviolett", "Viola ametista", "Violeta ametista", "Amethistpaars", "Ametystowy fiolet", "Ametist Moru", "Аметистовый фиолетовый", "بنفسجي جمشتي", "Ametistviolett", "アメジストバイオレット", "자수정 보라", "紫水晶紫"],
  "theme.violet.desc": ["Deep amethyst studio aura", "Aura profonde améthyste", "Aura profunda de amatista", "Tiefe Amethyst-Aura", "Profonda aura ametista", "Aura profunda de ametista", "Diepe amethistaura", "Głęboka ametystowa aura", "Derin ametist aura", "Глубокая аметистовая аура", "هالة جمشتية عميقة", "Djup ametistaura", "深いアメジストのオーラ", "깊은 자수정 아우라", "深邃的紫水晶光晕"],
  "theme.emerald.name": ["Boreal Emerald", "Émeraude Boréale", "Esmeralda boreal", "Boreales Smaragd", "Smeraldo boreale", "Esmeralda boreal", "Boreaal smaragd", "Borealny szmaragd", "Kuzey Zümrütü", "Северный изумруд", "زمردي شمالي", "Boreal smaragd", "ボレアルエメラルド", "북극 에메랄드", "极光翡翠"],
  "theme.emerald.desc": ["Mineral forest green & mint", "Vert forêt minéral & menthe", "Verde bosque mineral y menta", "Mineralisches Waldgrün & Minze", "Verde foresta minerale e menta", "Verde-floresta mineral e menta", "Mineraal bosgroen & munt", "Mineralna leśna zieleń i mięta", "Mineral orman yeşili ve nane", "Минеральный лесной зелёный и мята", "أخضر غابات معدني ونعناعي", "Mineralisk skogsgrön & mynta", "ミネラルな森の緑とミント", "광물빛 숲 초록과 민트", "矿物森林绿与薄荷"],
  "theme.rose.name": ["Rose Quartz", "Rose Quartz", "Cuarzo rosa", "Rosenquarz", "Quarzo rosa", "Quartzo rosa", "Rozenkwarts", "Kwarc różowy", "Gül Kuvars", "Розовый кварц", "كوارتز وردي", "Rosenkvarts", "ローズクォーツ", "로즈 쿼츠", "玫瑰石英"],
  "theme.rose.desc": ["Soft quartz & crimson velvet", "Velours carmin & quartz doux", "Cuarzo suave y terciopelo carmesí", "Sanfter Quarz & karmesinroter Samt", "Quarzo tenue e velluto cremisi", "Quartzo suave e veludo carmesim", "Zacht kwarts & karmozijnrood fluweel", "Delikatny kwarc i karmazynowy aksamit", "Yumuşak kuvars ve kızıl kadife", "Мягкий кварц и малиновый бархат", "كوارتز ناعم ومخمل قرمزي", "Mjuk kvarts & karmosinröd sammet", "やわらかなクォーツと深紅のベルベット", "부드러운 쿼츠와 진홍 벨벳", "柔和石英与绯红天鹅绒"],
  "theme.cobalt.name": ["Midnight Cobalt", "Cobalt Nuit", "Cobalto medianoche", "Mitternachtskobalt", "Cobalto di mezzanotte", "Cobalto da meia-noite", "Middernachtkobalt", "Północny kobalt", "Gece Yarısı Kobalt", "Полуночный кобальт", "كوبالت منتصف الليل", "Midnattskobolt", "ミッドナイトコバルト", "미드나이트 코발트", "午夜钴蓝"],
  "theme.cobalt.desc": ["Deep sapphire & steel blue", "Bleu saphir profond & acier", "Zafiro profundo y azul acero", "Tiefes Saphirblau & Stahlblau", "Zaffiro profondo e blu acciaio", "Safira profunda e azul-aço", "Diep saffierblauw & staalblauw", "Głęboki szafir i stalowy błękit", "Derin safir ve çelik mavisi", "Глубокий сапфир и стальной синий", "ياقوتي عميق وأزرق فولاذي", "Djup safir & stålblått", "深いサファイアとスチールブルー", "깊은 사파이어와 스틸 블루", "深蓝宝石与钢蓝"],
  "theme.frost.name": ["Frosted Light", "Clair Givré", "Claro esmerilado", "Mattglas hell", "Chiaro satinato", "Claro fosco", "Mat licht", "Szronione światło", "Buzlu Açık", "Матовый светлый", "فاتح مصنفر", "Frostat ljust", "フロストライト", "서리 낀 라이트", "磨砂浅色"],
  "theme.frost.desc": ["Bright mineral frosted glass", "Verre minéral lumineux", "Cristal mineral esmerilado y luminoso", "Helles mineralisches Milchglas", "Vetro minerale satinato e luminoso", "Vidro mineral fosco e luminoso", "Helder mineraal matglas", "Jasne mineralne matowe szkło", "Aydınlık mineral buzlu cam", "Светлое минеральное матовое стекло", "زجاج معدني مصنفر مشرق", "Ljust mineraliskt frostat glas", "明るいミネラル調の曇りガラス", "밝은 미네랄 서리 유리", "明亮的矿物磨砂玻璃"],

  // Wheel skin descriptions.
  "skin.kaona_glass.desc": ["Obsidian continuous sectors & fine halo", "Secteurs continus obsidienne & halo fin", "Sectores continuos de obsidiana y halo fino", "Durchgehende Obsidian-Sektoren & feiner Halo", "Settori continui in ossidiana e alone sottile", "Setores contínuos de obsidiana e halo fino", "Doorlopende obsidiaan sectoren & fijne halo", "Ciągłe obsydianowe sektory i delikatna aureola", "Kesintisiz obsidyen dilimler ve ince hale", "Сплошные обсидиановые секторы и тонкое гало", "قطاعات متصلة من الأوبسيديان وهالة رقيقة", "Sammanhängande obsidiansektorer & fin gloria", "黒曜石の連続セクターと繊細なハロー", "연속된 흑요석 섹터와 은은한 후광", "连续的黑曜石扇区与细腻光晕"],
  "skin.floating_pills.desc": ["Floating rounded pills with no background disk", "Capsules indépendantes sans disque de fond", "Cápsulas flotantes sin disco de fondo", "Schwebende Kapseln ohne Hintergrundscheibe", "Capsule fluttuanti senza disco di fondo", "Cápsulas flutuantes sem disco de fundo", "Zwevende capsules zonder achtergrondschijf", "Pływające kapsuły bez tarczy w tle", "Arka plan diski olmayan yüzen kapsüller", "Парящие капсулы без фонового диска", "كبسولات عائمة بلا قرص خلفي", "Svävande kapslar utan bakgrundsskiva", "背景ディスクのない浮遊カプセル", "배경 원판 없이 떠 있는 캡슐", "无底盘的悬浮胶囊"],
  "skin.minimal_orbit.desc": ["Seamless ring with sliding accent arc", "Anneau continu sans cloisons & arc glissant", "Anillo continuo con arco de acento deslizante", "Nahtloser Ring mit gleitendem Akzentbogen", "Anello continuo con arco d'accento scorrevole", "Anel contínuo com arco de destaque deslizante", "Naadloze ring met glijdende accentboog", "Ciągły pierścień z przesuwanym łukiem akcentu", "Kayan vurgu yaylı kesintisiz halka", "Цельное кольцо со скользящей дугой-акцентом", "حلقة متصلة بقوس تمييز منزلق", "Sömlös ring med glidande accentbåge", "継ぎ目のないリングと滑るアクセントアーク", "이음새 없는 링과 미끄러지는 강조 호", "无缝圆环与滑动强调弧"],
  "skin.tactical_hud.desc": ["360° degree ticks, crisp gaps & reticle", "Graduations 360°, entailles franches & réticule", "Graduación de 360°, cortes nítidos y retícula", "360°-Skala, klare Einschnitte & Fadenkreuz", "Graduazioni a 360°, tagli netti e mirino", "Graduação de 360°, cortes nítidos e retículo", "360°-gradenverdeling, scherpe inkepingen & dradenkruis", "Podziałka 360°, wyraźne nacięcia i celownik", "360° derece işaretleri, keskin boşluklar ve nişangâh", "Шкала 360°, чёткие зазоры и прицел", "تدريج 360° وفواصل حادة ومنظار تصويب", "360°-gradering, skarpa skåror & hårkors", "360°の目盛り、くっきりした切れ込みと照準", "360° 눈금, 선명한 틈, 조준선", "360° 刻度、清晰缺口与准星"],
  "skin.soft_aura.desc": ["Borderless sectors with soft ambient glow", "Sans bordures dures, halo organique Kaona", "Sectores sin bordes con suave resplandor ambiental", "Randlose Sektoren mit weichem Umgebungsglühen", "Settori senza bordi con morbido bagliore ambientale", "Setores sem bordas com brilho ambiente suave", "Randloze sectoren met zachte sfeerglans", "Sektory bez obramowań z miękką poświatą", "Kenarlıksız dilimler ve yumuşak ortam parıltısı", "Секторы без границ с мягким окружающим свечением", "قطاعات بلا حدود مع وهج محيطي ناعم", "Kantlösa sektorer med mjuk omgivande glöd", "枠線のないセクターとやわらかな環境光", "테두리 없는 섹터와 부드러운 주변 광채", "无边框扇区与柔和环境光晕"],
  "skin.compact_zen.desc": ["Compact footprint (-20%) & pure icons", "Format réduit (-20 %) & icônes pures", "Formato compacto (-20 %) e iconos puros", "Kompaktes Format (-20 %) & reine Symbole", "Formato compatto (-20%) e icone pure", "Formato compacto (-20%) e ícones puros", "Compact formaat (-20%) & pure pictogrammen", "Zmniejszony rozmiar (-20%) i same ikony", "Küçük boyut (-%20) ve yalın simgeler", "Компактный размер (-20 %) и чистые значки", "حجم مدمج (-20%) وأيقونات خالصة", "Kompakt format (-20 %) & rena ikoner", "コンパクト（-20%）でアイコンのみ", "축소된 크기(-20%)와 아이콘만 표시", "紧凑尺寸（-20%）与纯图标"],

  // Ring layout descriptions.
  "ring.paged_single.desc": ["Clean single button layer; scroll wheel flips to Page 2 on demand", "Une seule épaisseur épurée ; la molette bascule vers la 2e page si besoin", "Una sola capa limpia; la rueda del ratón pasa a la página 2 si hace falta", "Eine schlanke Ebene; das Mausrad blättert bei Bedarf zu Seite 2", "Un solo livello pulito; la rotella passa alla pagina 2 se serve", "Uma única camada limpa; a roda do mouse vai para a página 2 quando preciso", "Eén strakke laag; het muiswiel gaat zo nodig naar pagina 2", "Jedna czysta warstwa; kółko myszy przełącza na stronę 2, gdy trzeba", "Tek ve sade bir katman; gerekirse fare tekerleği 2. sayfaya geçirir", "Один аккуратный слой; колесо мыши при необходимости переключает на страницу 2", "طبقة واحدة أنيقة؛ تنقلك عجلة الفأرة إلى الصفحة 2 عند الحاجة", "Ett rent lager; mushjulet bläddrar till sida 2 vid behov", "すっきりした1層。必要に応じてスクロールで2ページ目へ切り替え", "깔끔한 단일 층, 필요하면 휠로 2페이지로 전환", "简洁的单层；需要时滚轮可切换到第 2 页"],
  "ring.single.desc": ["Primary ring only, zero secondary ring", "Uniquement l’anneau principal, zéro couronne secondaire", "Solo el anillo principal, sin anillo secundario", "Nur der Hauptring, kein zweiter Ring", "Solo l'anello principale, nessun anello secondario", "Somente o anel principal, sem anel secundário", "Alleen de hoofdring, geen tweede ring", "Tylko pierścień główny, bez pierścienia dodatkowego", "Yalnızca ana halka, ikinci halka yok", "Только основное кольцо, без второго кольца", "الحلقة الرئيسية فقط، بلا حلقة ثانوية", "Endast huvudringen, ingen sekundär ring", "メインリングのみ。サブリングなし", "기본 링만 표시, 보조 링 없음", "仅主圆环，无副圆环"],
  "ring.dual.desc": ["Inner contextual Ring 1 + outer system Ring 2", "Anneau 1 contextuel + Anneau 2 système affichés ensemble", "Anillo 1 contextual interior + anillo 2 de sistema exterior", "Innerer kontextbezogener Ring 1 + äußerer System-Ring 2", "Anello 1 contestuale interno + anello 2 di sistema esterno", "Anel 1 contextual interno + anel 2 de sistema externo", "Binnenste contextuele ring 1 + buitenste systeemring 2", "Wewnętrzny pierścień 1 kontekstowy + zewnętrzny pierścień 2 systemowy", "İçte bağlamsal Halka 1 + dışta sistem Halka 2", "Внутреннее контекстное кольцо 1 + внешнее системное кольцо 2", "الحلقة 1 السياقية في الداخل + الحلقة 2 للنظام في الخارج", "Inre kontextuell ring 1 + yttre systemring 2", "内側にコンテキストのリング1、外側にシステムのリング2", "안쪽 상황별 링 1 + 바깥쪽 시스템 링 2", "内圈情境圆环 1 + 外圈系统圆环 2"],

  // Missing translations outside en/fr/es/de in Topbar & Settings.
  "topbar.pause": ["Pause", "Pause", "Pausa", "Pause", "Pausa", "Pausa", "Pauze", "Pauza", "Duraklat", "Пауза", "إيقاف مؤقت", "Pausa", "一時停止", "일시정지", "暂停"],
  "settings.langDetected": ["Active language", "Langue active", "Idioma activo", "Aktive Sprache", "Lingua attiva", "Idioma ativo", "Actieve taal", "Aktywny język", "Etkin dil", "Активный язык", "اللغة النشطة", "Aktivt språk", "使用中の言語", "활성 언어", "当前语言"],
  "settings.themeDesc": ["Choose from 8 signature Kaona themes applied to Studio and the Radial Wheel.", "Choisissez parmi 8 thèmes Kaona appliqués au Studio et à la Roue radiale.", "Elige entre 8 temas Kaona aplicados a Studio y a la Rueda radial.", "Wähle aus 8 Kaona-Designs für Studio und das Radialrad.", "Scegli tra 8 temi Kaona applicati a Studio e alla Ruota radiale.", "Escolha entre 8 temas Kaona aplicados ao Studio e à Roda radial.", "Kies uit 8 Kaona-thema's voor Studio en het Radiale Wiel.", "Wybierz jeden z 8 motywów Kaona dla Studio i koła radialnego.", "Studio ve Radyal Tekerlek için 8 özel Kaona temasından birini seçin.", "Выберите одну из 8 фирменных тем Kaona для Studio и радиального колеса.", "اختر من بين 8 سمات Kaona مميزة لـ Studio والعجلة الشعاعية.", "Välj bland 8 Kaona-teman för Studio och det radiella hjulet.", "Studio とラジアルホイールに適用される 8 つの Kaona テーマから選択します。", "Studio와 방사형 휠에 적용되는 8가지 Kaona 테마 중 선택하세요.", "从 8 款 Kaona 专属主题中选择，应用于 Studio 与径向轮盘。"],
  "settings.livingCover": ["Animated background", "Fond animé", "Fondo animado", "Animierter Hintergrund", "Sfondo animato", "Fundo animado", "Geanimeerde achtergrond", "Animowane tło", "Animasyonlu arka plan", "Анимированный фон", "خلفية متحركة", "Animerad bakgrund", "アニメーション背景", "애니메이션 배경", "动画背景"],
};

const ALL_ROWS: Record<string, StudioRow> = { ...EDITOR_ROWS, ...PROFILE_ROWS, ...MACRO_ROWS, ...SETTINGS_ROWS, ...SCREEN_ROWS };

export const STUDIO_ROWS = ALL_ROWS;
export const STUDIO_KEYS = Object.keys(ALL_ROWS);

/** Text of `key` in `locale`, or undefined when the key is not a Studio row. */
export function studioText(locale: SupportedLocale, key: string): string | undefined {
  const row = ALL_ROWS[key];
  if (!row) return undefined;
  const idx = STUDIO_LOCALE_ORDER.indexOf(locale);
  return row[idx >= 0 ? idx : 0] || row[0];
}

/** Replaces {0}, {1}… in `template`. */
export function fmt(template: string, ...values: Array<string | number>): string {
  return template.replace(/\{(\d+)\}/g, (_m, i: string) => String(values[Number(i)] ?? ""));
}

/** Studio text for a key known to exist (falls back to the key itself). */
export function ST(locale: SupportedLocale, key: string): string {
  return studioText(locale, key) ?? key;
}

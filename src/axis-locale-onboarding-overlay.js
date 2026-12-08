'use strict';
/** Curated setup-flow strings added after main locale packs (merged into axis-locale-split). */
(function (root) {
    const I = root && root.AxisI18n;
    if (!I || typeof I.registerPacks !== 'function') return;
    I.registerPacks({
        de: {
            'onboarding.personalize.label': 'Aussehen',
            'onboarding.personalize.title': 'Sprache & Aussehen',
            'onboarding.license.label': 'Lizenz',
            'onboarding.license.lead': 'GPL v3. Akzeptieren, um Axis zu nutzen.',
            'onboarding.license.summary': 'GNU GPLv3. Unten lesen, dann akzeptieren.',
            'onboarding.license.loading': 'Lizenz wird geladen…',
            'onboarding.license.accepted': 'Akzeptiert',
            'onboarding.license.fullHint': 'Siehe LICENSE.md im App-Ordner.',
            'onboarding.license.declineTitle': 'Axis beenden?',
            'onboarding.license.declineBody':
                'Ohne Zustimmung zur Lizenz wird Axis geschlossen. Öffnen Sie Axis erneut und akzeptieren Sie die Lizenz.',
            'onboarding.license.agree':
                'Ich habe die GNU General Public License v3.0 gelesen und stimme zu',
            'onboarding.license.loadError':
                'LICENSE.md konnte nicht geladen werden. Axis neu installieren oder Einstellungen → Info.',
            'onboarding.license.skipBlocked': 'Lizenz akzeptieren, um zu überspringen oder die Einrichtung abzuschließen.',
            'onboarding.data.lead': 'Von einem anderen Browser auf diesem Computer importieren oder neu beginnen.',
            'onboarding.data.importDesc':
                'Lesezeichen, Verlauf und Profile von einem anderen Browser auf diesem Computer übernehmen.',
            'onboarding.data.freshDesc':
                'Mit einem leeren Axis-Profil starten. Import jederzeit unter Einstellungen → Profile.',
            'onboarding.language.universalTitle': 'Alle Profile',
            'onboarding.urlBar.standardHint': 'Immer oben auf der Seite sichtbar.',
            'onboarding.urlBar.floatHint': 'Verborgen, bis Sie den oberen Rand berühren.',
            'onboarding.ready.lead': 'So starten wir Axis, wenn Sie es öffnen.',
            'onboarding.ready.theme': 'Design',
            'onboarding.ready.importDone': 'Importiert',
            'onboarding.ready.desc': 'Axis öffnen.',
            'onboarding.import.otherMeta': 'Browser aus dem Programme-Ordner wählen.',
            'onboarding.import.otherAppFail': 'Dieser Browser konnte nicht verwendet werden. Einmal öffnen und erneut wählen.',
            'onboarding.import.preview.favorites': '{count} Favoriten',
            'onboarding.import.preview.pinned': '{count} angeheftete Tabs',
            'onboarding.import.preview.groups': '{count} Tab-Gruppen',
            'onboarding.import.preview.tabs': '{count} offene Tabs',
            'onboarding.import.preview.history': '{count} Verlaufseinträge',
            'onboarding.import.preview.passwords': '{count} Passwörter',
            'onboarding.import.preview.none': 'Nichts entspricht Ihren Importoptionen.',
            'onboarding.import.previewAcrossProfiles': 'Über {count} Profile:',
            'onboarding.import.continueBlocked': 'Zuerst „Jetzt importieren“ ausführen.',
            'onboarding.import.errorNoProfiles': 'Keine Profile ausgewählt.',
            'onboarding.import.errorProfileFailed': '{name} konnte nicht importiert werden.',
            'onboarding.stepProgress': '{current} / {total}',
            'onboarding.license.actionsAria': 'Lizenzvereinbarung',
            'onboarding.import.detectedBrowsers': 'Erkannte Browser',
            'onboarding.look.themeColorAria': 'Designfarbe',
            'onboarding.look.themeColorHexAria': 'Designfarbe (Hex)',
            'common.recommended': 'Empfohlen'
        },
        fr: {
            'onboarding.personalize.label': 'Apparence',
            'onboarding.personalize.title': 'Langue et apparence',
            'onboarding.license.label': 'Licence',
            'onboarding.license.lead': 'GPL v3. Acceptez pour utiliser Axis.',
            'onboarding.license.summary': 'GNU GPLv3. Lisez ci-dessous, puis acceptez.',
            'onboarding.license.loading': 'Chargement de la licence…',
            'onboarding.license.accepted': 'Acceptée',
            'onboarding.license.fullHint': 'Voir LICENSE.md dans le dossier de l’app.',
            'onboarding.license.declineTitle': 'Quitter Axis ?',
            'onboarding.license.declineBody':
                'Sans accepter la licence, Axis se fermera. Rouvrez Axis et acceptez pour continuer.',
            'onboarding.license.agree':
                'J’ai lu et j’accepte la GNU General Public License v3.0',
            'onboarding.license.loadError':
                'Impossible de charger LICENSE.md. Réinstallez Axis ou ouvrez Réglages → À propos.',
            'onboarding.license.skipBlocked': 'Acceptez la licence pour ignorer ou terminer la configuration.',
            'onboarding.data.lead': 'Importez depuis un autre navigateur sur cet ordinateur, ou recommencez à zéro.',
            'onboarding.data.importDesc':
                'Récupérez favoris, historique et profils d’un autre navigateur sur cet ordinateur.',
            'onboarding.data.freshDesc':
                'Profil Axis vide. Import possible plus tard dans Réglages → Profils.',
            'onboarding.language.universalTitle': 'Tous les profils',
            'onboarding.urlBar.standardHint': 'Toujours visible en haut de la page.',
            'onboarding.urlBar.floatHint': 'Masquée jusqu’au survol du bord supérieur.',
            'onboarding.ready.lead': 'Voici ce que nous utiliserons à l’ouverture d’Axis.',
            'onboarding.ready.theme': 'Thème',
            'onboarding.ready.importDone': 'Importé',
            'onboarding.ready.desc': 'Ouvrir Axis.'
        },
        es: {
            'onboarding.personalize.label': 'Aspecto',
            'onboarding.personalize.title': 'Idioma y aspecto',
            'onboarding.license.label': 'Licencia',
            'onboarding.license.lead': 'GPL v3. Acepte para usar Axis.',
            'onboarding.license.summary': 'GNU GPLv3. Léala abajo y acepte para continuar.',
            'onboarding.license.loading': 'Cargando licencia…',
            'onboarding.license.accepted': 'Aceptada',
            'onboarding.license.fullHint': 'Ver LICENSE.md en la carpeta de la app.',
            'onboarding.license.declineTitle': '¿Salir de Axis?',
            'onboarding.license.declineBody':
                'Sin aceptar la licencia, Axis se cerrará. Ábralo de nuevo y acepte para continuar.',
            'onboarding.license.agree':
                'He leído y acepto la GNU General Public License v3.0',
            'onboarding.license.loadError':
                'No se pudo cargar LICENSE.md. Reinstale Axis o abra Ajustes → Acerca de.',
            'onboarding.license.skipBlocked': 'Acepte la licencia para omitir o terminar la configuración.',
            'onboarding.data.lead': 'Importe desde otro navegador en este equipo o empiece de cero.',
            'onboarding.data.importDesc':
                'Traiga marcadores, historial y perfiles de otro navegador en este equipo.',
            'onboarding.data.freshDesc':
                'Perfil Axis vacío. Puede importar después en Ajustes → Perfiles.',
            'onboarding.language.universalTitle': 'Todos los perfiles',
            'onboarding.urlBar.standardHint': 'Siempre visible en la parte superior de la página.',
            'onboarding.urlBar.floatHint': 'Oculta hasta pasar el cursor cerca del borde superior.',
            'onboarding.ready.lead': 'Esto es lo que usaremos al abrir Axis.',
            'onboarding.ready.theme': 'Tema',
            'onboarding.ready.importDone': 'Importado',
            'onboarding.ready.desc': 'Abrir Axis.'
        },
        it: {
            'onboarding.personalize.label': 'Aspetto',
            'onboarding.personalize.title': 'Lingua e aspetto',
            'onboarding.license.summary': 'GNU GPLv3. Leggi sotto, poi accetta.',
            'onboarding.data.importDesc':
                'Porta segnalibri, cronologia e profili da un altro browser su questo computer.',
            'onboarding.data.freshDesc':
                'Profilo Axis vuoto. Puoi importare dopo in Impostazioni → Profili.',
            'onboarding.language.universalTitle': 'Tutti i profili',
            'onboarding.urlBar.standardHint': 'Sempre visibile in alto nella pagina.',
            'onboarding.urlBar.floatHint': 'Nascosta finché non passi vicino al bordo superiore.',
            'onboarding.ready.lead': 'Ecco cosa useremo quando apri Axis.',
            'onboarding.ready.theme': 'Tema',
            'onboarding.ready.importDone': 'Importato'
        },
        'pt-BR': {
            'onboarding.personalize.title': 'Idioma e aparência',
            'onboarding.license.summary': 'GNU GPLv3. Leia abaixo e aceite para continuar.',
            'onboarding.data.importDesc':
                'Traga favoritos, histórico e perfis de outro navegador neste computador.',
            'onboarding.data.freshDesc':
                'Perfil Axis vazio. Importe depois em Configurações → Perfis.',
            'onboarding.language.universalTitle': 'Todos os perfis',
            'onboarding.urlBar.standardHint': 'Sempre visível no topo da página.',
            'onboarding.urlBar.floatHint': 'Oculta até passar o mouse perto da borda superior.',
            'onboarding.ready.lead': 'É isso que usaremos ao abrir o Axis.',
            'onboarding.ready.theme': 'Tema',
            'onboarding.ready.importDone': 'Importado'
        },
        ja: {
            'onboarding.personalize.title': '言語と外観',
            'onboarding.license.summary': 'GNU GPLv3。下を読んで同意してください。',
            'onboarding.data.importDesc': 'このパソコンの別ブラウザからブックマーク、履歴、プロファイルを移行します。',
            'onboarding.data.freshDesc': '空の Axis プロファイルで開始。後から設定 → プロファイルでインポートできます。',
            'onboarding.language.universalTitle': 'すべてのプロファイル',
            'onboarding.urlBar.standardHint': 'ページ上部に常に表示されます。',
            'onboarding.urlBar.floatHint': '上端にカーソルを寄せるまで非表示です。',
            'onboarding.ready.lead': 'Axis を開くときに使う内容です。',
            'onboarding.ready.theme': 'テーマ',
            'onboarding.ready.importDone': 'インポート済み'
        },
        ko: {
            'onboarding.personalize.title': '언어 및 모양',
            'onboarding.license.summary': 'GNU GPLv3. 아래를 읽고 동의하세요.',
            'onboarding.data.importDesc': '이 컴퓨터의 다른 브라우저에서 북마크, 기록, 프로필을 가져옵니다.',
            'onboarding.data.freshDesc': '빈 Axis 프로필로 시작합니다. 나중에 설정 → 프로필에서 가져올 수 있습니다.',
            'onboarding.language.universalTitle': '모든 프로필',
            'onboarding.urlBar.standardHint': '페이지 상단에 항상 표시됩니다.',
            'onboarding.urlBar.floatHint': '위쪽 가장자리에 마우스를 올릴 때까지 숨겨집니다.',
            'onboarding.ready.lead': 'Axis를 열 때 사용할 설정입니다.',
            'onboarding.ready.theme': '테마',
            'onboarding.ready.importDone': '가져옴'
        },
        'zh-CN': {
            'onboarding.personalize.title': '语言和外观',
            'onboarding.license.summary': 'GNU GPLv3。请阅读下文并同意以继续。',
            'onboarding.data.importDesc': '从此电脑上的其他浏览器导入书签、历史记录和配置文件。',
            'onboarding.data.freshDesc': '使用全新的 Axis 配置文件。稍后可在设置 → 配置文件中导入。',
            'onboarding.language.universalTitle': '所有配置文件',
            'onboarding.urlBar.standardHint': '始终显示在页面顶部。',
            'onboarding.urlBar.floatHint': '将鼠标移到顶部边缘前隐藏。',
            'onboarding.ready.lead': '打开 Axis 时将使用以下设置。',
            'onboarding.ready.theme': '主题',
            'onboarding.ready.importDone': '已导入'
        },
        nl: {
            'onboarding.personalize.title': 'Taal en uiterlijk',
            'onboarding.license.summary': 'GNU GPLv3. Lees hieronder en accepteer om door te gaan.',
            'onboarding.data.importDesc':
                'Neem bladwijzers, geschiedenis en profielen over van een andere browser op deze computer.',
            'onboarding.data.freshDesc':
                'Leeg Axis-profiel. Later importeren via Instellingen → Profielen.',
            'onboarding.language.universalTitle': 'Alle profielen',
            'onboarding.urlBar.standardHint': 'Altijd zichtbaar bovenaan de pagina.',
            'onboarding.urlBar.floatHint': 'Verborgen tot u de bovenrand nadert.',
            'onboarding.ready.lead': 'Dit gebruiken we wanneer u Axis opent.',
            'onboarding.ready.theme': 'Thema',
            'onboarding.ready.importDone': 'Geïmporteerd'
        },
        ru: {
            'onboarding.personalize.title': 'Язык и оформление',
            'onboarding.license.summary': 'GNU GPLv3. Прочитайте ниже и примите для продолжения.',
            'onboarding.data.importDesc':
                'Перенесите закладки, историю и профили из другого браузера на этом компьютере.',
            'onboarding.data.freshDesc':
                'Пустой профиль Axis. Импорт позже в Настройки → Профили.',
            'onboarding.language.universalTitle': 'Все профили',
            'onboarding.urlBar.standardHint': 'Всегда видна вверху страницы.',
            'onboarding.urlBar.floatHint': 'Скрыта, пока не наведёте курсор к верхнему краю.',
            'onboarding.ready.lead': 'Эти настройки будут использоваться при запуске Axis.',
            'onboarding.ready.theme': 'Тема',
            'onboarding.ready.importDone': 'Импортировано'
        }
    });
})(typeof window !== 'undefined' ? window : typeof globalThis !== 'undefined' ? globalThis : this);

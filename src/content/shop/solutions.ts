import { tri } from '../trilingual'

/**
 * The words of the starting points (PROMPT 40): the band that lists the five situations, the three pages of their own and the parts every
 * conversion band shares (the next step, what is good to know up front, the kind of work a project shows). Starting copy for the owner to
 * confirm, editable under "Website texts" like the rest of the shop. The shop's rules apply (content/services/services.test.ts,
 * content/solutions.test.ts): no price, discount, percentage, length of time, guarantee, superlative, testimonial or result; what a page
 * offers is what the shop's own data offers. Where something is not in the portfolio, the page says so.
 */

export const solutions = {
  eyebrow: tri('Kiindulópont', 'Starting point', 'Startpunt'),

  band: {
    title: tri('Honnan indulsz?', 'Where are you starting from?', 'Waar begin je?'),
    intro: tri(
      'Öt gyakori helyzet. Mindegyikhez tartozik egy oldal, amely elmondja, mit kapsz, mit nézhetsz meg előtte, és hogyan indulunk.',
      'Five common situations. Each has a page that says what you get, what you can look at first and how we start.',
      'Vijf veelvoorkomende situaties. Elk heeft een pagina die zegt wat je krijgt, wat je eerst kunt bekijken en hoe we beginnen.',
    ),
    open: tri('Megnézem', 'Take a look', 'Bekijken'),
    items: {
      webDevelopment: {
        title: tri('Weboldalra van szükségem', 'I need a website', 'Ik heb een website nodig'),
        text: tri('Saját megjelenés és világos szerkezet, minden képernyőn.', 'A look of its own and a clear structure, on every screen.', 'Een eigen uitstraling en een heldere structuur, op elk scherm.'),
      },
      digitalExperiences: {
        title: tri('Valami látványos és interaktív', 'Something visual and interactive', 'Iets visueels en interactiefs'),
        text: tri('Mozgás, animáció és 3D, ahol a mondanivalót szolgálja.', 'Motion, animation and 3D where they carry the message.', 'Beweging, animatie en 3D waar ze de boodschap dragen.'),
      },
      businessPlatforms: {
        title: tri('Üzleti rendszer vagy webáruház', 'A business platform or an online shop', 'Een bedrijfsplatform of een webshop'),
        text: tri(
          'Webalkalmazás, belső eszköz, ügyfélportál, és az eszközeid összekötése.',
          'A web application, an internal tool, a customer portal, and connecting your tools.',
          'Een webapplicatie, een interne tool, een klantenportaal en het koppelen van je tools.',
        ),
      },
      fullExperience: {
        title: tri('Egy teljesen egyedi termék', 'A fully custom product', 'Een volledig eigen product'),
        text: tri('Az ötletedtől a kész digitális termékig.', 'From your idea to a finished digital product.', 'Van je idee tot een af digitaal product.'),
      },
      maintenance: {
        title: tri('Már van weboldalam', 'I already have a website', 'Ik heb al een website'),
        text: tri('Gondozás, kisebb módosítások és továbbfejlesztés.', 'Looking after it, small changes and further development.', 'Onderhoud, kleine aanpassingen en verdere ontwikkeling.'),
      },
    },
  },

  sections: {
    fit: tri('Kinek szól', 'Who it is for', 'Voor wie het is'),
    get: tri('Mit kapsz', 'What you get', 'Wat je krijgt'),
    getIntro: tri(
      'Ugyanez szerepel a szolgáltatások és a csomagok saját oldalán is; a pontos terjedelmet az ajánlat rögzíti.',
      'The same is listed on the pages of the services and the packages; the quote sets the exact scope.',
      'Hetzelfde staat op de pagina’s van de diensten en de pakketten; de offerte legt de precieze omvang vast.',
    ),
    how: tri('Hogyan haladunk', 'How it works', 'Hoe het werkt'),
    howIntro: tri(
      'Minden projekt ugyanígy halad, a mérettől függetlenül.',
      'Every project runs this way, whatever its size.',
      'Elk project loopt zo, hoe groot het ook is.',
    ),
    work: tri('Amit megnézhetsz', 'Work to look at', 'Werk om te bekijken'),
    packages: tri('Csomagok, amelyek illenek hozzá', 'Packages that suit it', 'Pakketten die erbij passen'),
    packagesIntro: tri(
      'Egy csomag kiindulópont: megmutatja, mi tartozik bele, a pontos terjedelem az ajánlatban lesz.',
      'A package is a starting point: it shows what is included, and the quote sets the exact scope.',
      'Een pakket is een startpunt: het laat zien wat erbij hoort, de offerte legt de precieze omvang vast.',
    ),
    trust: tri('Amit előre tudni érdemes', 'Good to know up front', 'Goed om vooraf te weten'),
    faq: tri('Kérdések', 'Questions', 'Vragen'),
    faqIntro: tri('Rövid válaszok a leggyakoribb kérdésekre.', 'Short answers to the questions people ask most.', 'Korte antwoorden op de vragen die het vaakst gesteld worden.'),
  },

  labels: {
    fromService: tri('{name}', 'From {name}', 'Uit {name}'),
    fromPackage: tri('A {name} csomagban', 'In the {name} package', 'In het pakket {name}'),
    openService: tri('A szolgáltatás oldala', 'Open the service', 'Naar de dienst'),
    openPackage: tri('A csomag oldala', 'Open the package', 'Naar het pakket'),
    suitsTitle: tri('Kapcsolódó szolgáltatások', 'Related services', 'Verwante diensten'),
    labTag: tri('A Labban, ezen az oldalon', 'In the Lab, on this site', 'In het Lab, op deze site'),
    openLab: tri('Kipróbálom', 'Try it', 'Proberen'),
    notFitTitle: tri('Nem egészen ez?', 'Not quite this?', 'Niet helemaal dit?'),
    notFitLink: tri('Ide érdemes inkább menni', 'Go here instead', 'Ga liever hierheen'),
  },

  pages: {
    digitalExperiences: {
      title: tri('Egyedi digitális élmények', 'Custom digital experiences', 'Digitale ervaringen op maat'),
      lead: tri(
        'Weboldalak és felületek, ahol a mozgás, az animáció és a 3D a mondanivalót szolgálja, és amelyek a telefonra és a kevesebb mozgást kérő látogatóra is gondolnak.',
        'Websites and interfaces where motion, animation and 3D carry the message, built with phones and visitors who prefer less motion in mind.',
        'Websites en interfaces waar beweging, animatie en 3D de boodschap dragen, gebouwd met telefoons en bezoekers die minder beweging willen in gedachten.',
      ),
      fit: [
        tri('Egy termék vagy ötlet bemutatása, amely többet kíván egy hagyományos oldalnál.', 'Presenting a product or an idea that needs more than an ordinary page.', 'Een product of idee tonen dat meer vraagt dan een gewone pagina.'),
        tri('Egy kampányhoz vagy bemutatkozáshoz saját vizuális nyelv kell.', 'A campaign or an introduction needs a visual language of its own.', 'Een campagne of een introductie vraagt om een eigen beeldtaal.'),
        tri(
          'Már megvan a terv, és valaki kell, aki pontosan megépíti, a mozgással együtt.',
          'You already have a design and need someone to build it exactly, motion included.',
          'Je hebt al een ontwerp en zoekt iemand die het precies bouwt, beweging inbegrepen.',
        ),
      ],
      notFit: tri(
        'Ha elsősorban egy áttekinthető céges oldalra van szükséged, a weboldalfejlesztés a jobb kiindulópont.',
        'If what you need most is a clear business site, Website Development is the better place to start.',
        'Heb je vooral een overzichtelijke bedrijfssite nodig, dan is Website-ontwikkeling een beter startpunt.',
      ),
      workIntro: tri(
        'A Lab élményei ezen az oldalon futnak: nyisd meg őket, és próbáld ki, mit jelent ez a gyakorlatban.',
        'The Lab’s experiences run on this site: open them and try what this means in practice.',
        'De ervaringen in het Lab draaien op deze site: open ze en probeer zelf wat dit in de praktijk betekent.',
      ),
      alternative: tri('Már van tervem', 'I already have a design', 'Ik heb al een ontwerp'),
      final: {
        title: tri('Mesélj az ötletedről', 'Tell me about your idea', 'Vertel me over je idee'),
        text: tri(
          'A FULL EXPERIENCE űrlap néhány kérdésen vezet végig, és a válaszaid alapján egyedi ajánlatot kapsz.',
          'The FULL EXPERIENCE form takes you through a few questions, and you get a custom quote based on your answers.',
          'Het FULL EXPERIENCE-formulier leidt je door een paar vragen, en op basis van je antwoorden krijg je een offerte op maat.',
        ),
      },
    },
    businessPlatforms: {
      title: tri('Webáruházak és üzleti platformok', 'E-commerce and business platforms', 'Webshops en platforms voor bedrijven'),
      lead: tri(
        'Böngészőben használt szoftver a te folyamatod köré: foglalás, rendelés, ügyfélportál, belső eszköz vagy webáruház, összekötve azokkal az eszközökkel, amelyeket már használsz.',
        'Software people use in their browser, built around your process: bookings, orders, a customer portal, an internal tool or an online shop, connected to the tools you already use.',
        'Software in de browser, gebouwd rond jouw werkwijze: boekingen, bestellingen, een klantenportaal, een interne tool of een webshop, gekoppeld aan de tools die je al gebruikt.',
      ),
      fit: [
        tri('Egy folyamat ma táblázatokban és e-mailekben él, és egy helyre kellene kerülnie.', 'A process lives in spreadsheets and emails today and needs one place.', 'Een proces leeft nu in spreadsheets en e-mails en heeft één plek nodig.'),
        tri('Az ügyfeleidnek bejelentkezve kellene látniuk a saját adataikat.', 'Your customers should be able to sign in and see their own information.', 'Je klanten zouden moeten kunnen inloggen en hun eigen gegevens zien.'),
        tri('Online szeretnél értékesíteni, a munkamódszeredhez illő webáruházzal.', 'You want to sell online with a shop that fits the way you work.', 'Je wilt online verkopen met een webshop die past bij hoe jij werkt.'),
      ],
      notFit: tri(
        'Ha egy meglévő weboldalt kell gondozni vagy bővíteni, a karbantartás oldala a jó kiindulópont.',
        'If an existing website needs looking after or extending, the maintenance page is the place to start.',
        'Moet een bestaande website onderhouden of uitgebreid worden, dan is de pagina over onderhoud het startpunt.',
      ),
      workIntro: tri(
        'A portfólió ezen projektjei mutatnak ilyen munkát; mindegyiknél ott áll, mit érdemes megnézni.',
        'These portfolio projects show this kind of work; each says what to look at.',
        'Deze projecten uit het portfolio laten dit soort werk zien; bij elk staat waar je op kunt letten.',
      ),
      shopNote: tri(
        'Webáruház még nem szerepel a portfólióban. Egy webáruház egyedi projekt, ezért a FULL EXPERIENCE űrlappal indul, és az online fizetést az ajánlat előtt egyeztetjük.',
        'No online shop is in the portfolio yet. A shop is a custom project, so it starts with the FULL EXPERIENCE form, and online payments are settled before the quote.',
        'Er staat nog geen webshop in het portfolio. Een webshop is een project op maat, dus hij begint met het FULL EXPERIENCE-formulier, en online betalen stemmen we af vóór de offerte.',
      ),
      alternative: tri('Webáruház vagy egyedi rendszer', 'An online shop or a custom system', 'Een webshop of een systeem op maat'),
      final: {
        title: tri('Írd le a folyamatodat', 'Describe your process', 'Beschrijf je werkwijze'),
        text: tri(
          'Az ajánlatkérő a webalkalmazással és a Build csomaggal indul; bármelyiket megváltoztathatod.',
          'The request builder starts with a web application and the Build package; you can change either.',
          'De aanvraag begint met een webapplicatie en het pakket Build; je kunt beide wijzigen.',
        ),
      },
    },
    maintenance: {
      title: tri('Karbantartás és folyamatos támogatás', 'Maintenance and ongoing support', 'Onderhoud en doorlopende ondersteuning'),
      lead: tri(
        'Egy meglévő weboldal vagy alkalmazás gondozása: frissítések, kisebb módosítások, és ha kell, továbbfejlesztés lépésről lépésre.',
        'Looking after an existing website or application: updates, small changes and, when needed, further development step by step.',
        'Zorg voor een bestaande website of applicatie: updates, kleine aanpassingen en, als het nodig is, verdere ontwikkeling stap voor stap.',
      ),
      fit: [
        tri('Van egy működő oldalad, és szeretnéd, ha valaki rendszeresen ránézne.', 'You have a working site and want someone to look after it regularly.', 'Je hebt een werkende site en wilt dat iemand er regelmatig naar kijkt.'),
        tri('Apró módosítások kellenek, amelyek miatt nem éri meg új projektet indítani.', 'You need small changes that are not worth starting a new project for.', 'Je hebt kleine aanpassingen nodig die geen nieuw project waard zijn.'),
        tri('Egy meglévő oldalt szeretnél új részekkel továbbfejleszteni.', 'You want to develop an existing site further with new parts.', 'Je wilt een bestaande site verder ontwikkelen met nieuwe onderdelen.'),
      ],
      notFit: tri(
        'Ha teljesen új oldalra van szükséged, a weboldalfejlesztés a jobb kiindulópont.',
        'If you need an entirely new site, Website Development is the better place to start.',
        'Heb je een volledig nieuwe site nodig, dan is Website-ontwikkeling een beter startpunt.',
      ),
      final: {
        title: tri('Mondd el, mi van most', 'Tell me what you have now', 'Vertel wat je nu hebt'),
        text: tri(
          'Az ajánlatkérő a meglévő oldal továbbfejlesztésével és a Care csomaggal indul; bármelyiket megváltoztathatod.',
          'The request builder starts with developing an existing site and the Care package; you can change either.',
          'De aanvraag begint met het verder ontwikkelen van een bestaande site en het pakket Care; je kunt beide wijzigen.',
        ),
      },
    },
  },

  next: {
    title: tri('A következő lépés', 'The next step', 'De volgende stap'),
    builder: tri('Ajánlatkérés összeállítása', 'Build a quote request', 'Stel een offerteaanvraag samen'),
    fullExperience: tri('A projektem leírása', 'Describe my project', 'Mijn project beschrijven'),
    talkLead: tri('Inkább előbb beszélnél?', 'Rather talk first?', 'Liever eerst praten?'),
    consultation: tri('Konzultáció foglalása', 'Book a consultation', 'Plan een gesprek'),
    contact: tri('Kérdésem van', 'I have a question', 'Ik heb een vraag'),
  },

  sticky: {
    builder: tri('Ajánlatkérés', 'Request a quote', 'Offerte aanvragen'),
    fullExperience: tri('Projekt leírása', 'Describe it', 'Beschrijven'),
  },

  trust: {
    quoteOnly: {
      title: tri('Ár csak ajánlatban', 'Prices come in a quote', 'Prijzen staan in een offerte'),
      text: tri(
        'Itt nincs árlista: a pontos összeget a projektedre írt ajánlat tartalmazza.',
        'There is no price list here: the exact amount is in a quote written for your project.',
        'Hier staat geen prijslijst: het precieze bedrag staat in een offerte voor jouw project.',
      ),
    },
    notOrder: {
      title: tri('A kérés nem megrendelés', 'Asking is not ordering', 'Vragen is geen bestellen'),
      text: tri('Az ajánlatkérés elküldésével semmit sem vásárolsz meg.', 'Sending a request does not buy anything.', 'Met het versturen van een aanvraag koop je niets.'),
    },
    decide: {
      title: tri('Te döntesz az ajánlatról', 'You decide on the quote', 'Jij beslist over de offerte'),
      text: tri(
        'Az ajánlatot egy saját linken olvashatod el, és ott elfogadhatod, elutasíthatod, vagy módosítást kérhetsz.',
        'You read the quote on a link of your own, where you can accept it, decline it or ask for changes.',
        'Je leest de offerte via een eigen link, waar je hem kunt accepteren, afwijzen of om aanpassingen kunt vragen.',
      ),
    },
    realWork: {
      title: tri('Valódi munkák, jelölve', 'Real work, labelled', 'Echt werk, met uitleg'),
      text: tri(
        'A portfólió valódi projekteket mutat; ahol kipróbálható bemutató van, az kitalált mintaadatokkal fut, és ezt ki is írja.',
        'The portfolio shows real projects; where there is a demo to try, it runs on invented sample data and says so.',
        'Het portfolio toont echte projecten; waar een demo te proberen is, draait die op verzonnen voorbeeldgegevens en dat staat er ook bij.',
      ),
    },
  },
}

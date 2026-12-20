/**
 * Strictly rule-based, localized public-health & civil-preparedness advice templates.
 *
 * NEVER uses any LLM or generative text. Every output is deterministically selected
 * from curated `hazard × level × vulnerability` rules and ALWAYS pairs with the
 * persistent 112 emergency disclaimer.
 */

import type {
  HazardId,
  LanguageCode,
  PersonalProfile,
  RiskLevel,
} from '@aeolus/shared-types';

export interface HazardAdviceResult {
  items: string[];
  disclaimer: string;
}

export const EMERGENCY_DISCLAIMER: Readonly<Record<LanguageCode, string>> = {
  tr: "Tıbbi tavsiye değildir; acil durumlarda 112'yi (veya yerel acil hattınızı) arayın.",
  en: 'Not medical advice; in emergencies call 112 (or your local emergency number).',
};

export function getEmergencyDisclaimer(language: LanguageCode = 'tr'): string {
  return EMERGENCY_DISCLAIMER[language] ?? EMERGENCY_DISCLAIMER.tr;
}

const BASE_ADVICE: Readonly<Record<HazardId, Readonly<Record<RiskLevel, Readonly<Record<LanguageCode, readonly string[]>>>>>> = {
  heat: {
    1: {
      tr: ['Normal açık hava aktiviteleri güvenlidir; gün içinde düzenli su için.'],
      en: ['Normal outdoor activities are safe; maintain regular hydration throughout the day.'],
    },
    2: {
      tr: [
        'Öğle saatlerinde (11:00–16:00) gölgede dinlenin ve su tüketimini artırın.',
        'Açık renkli, nefes alan giysiler tercih edin.',
      ],
      en: [
        'Take shade breaks during peak midday hours (11:00–16:00) and increase fluid intake.',
        'Wear lightweight, light-colored, breathable clothing.',
      ],
    },
    3: {
      tr: [
        '11:00–16:00 arasında yoğun fiziksel efordan kaçının; serin ve gölge alanlarda kalın.',
        'Susamayı beklemeden sık sık su için; güneş gören pencerelerin perdelerini kapalı tutun.',
      ],
      en: [
        'Avoid strenuous exertion between 11:00 and 16:00; stay in shaded or cooled spaces.',
        'Drink water frequently before feeling thirsty and close blinds on sun-facing windows.',
      ],
    },
    4: {
      tr: [
        'Zorunlu olmadıkça öğle saatlerinde dışarı çıkmayın; serin veya klimalı ortamlarda bulunun.',
        'Baş dönmesi, mide bulantısı veya yoğun bitkinlik belirtilerine karşı kendinizi ve yakınlarınızı kontrol edin.',
        'Park halindeki araçlarda çocukları, yaşlıları veya evcil hayvanları kesinlikle bırakmayın.',
      ],
      en: [
        'Avoid going outdoors during peak heat unless necessary; stay in air-conditioned or cooled indoor spaces.',
        'Monitor yourself and others for heat exhaustion signs such as dizziness, nausea, or heavy fatigue.',
        'Never leave children, older adults, or pets inside parked vehicles.',
      ],
    },
    5: {
      tr: [
        'Aşırı sıcaklık tehlikesi: tüm açık hava çalışmalarını ve egzersizleri erteleyin, serin/klimalı sığınaklarda kalın.',
        'Elektrolitli sıvı desteği alın, ıslak soğuk kompres kullanın ve risk grubundaki komşularınızı telefonla kontrol edin.',
        'Sıcak çarpması (bilinç bulanıklığı, sıcak-kuru cilt, bayılma) belirtilerinde vakit kaybetmeden 112 ile iletişime geçin.',
      ],
      en: [
        'Extreme heat danger: postpone outdoor work and exercise and remain in air-conditioned or cooled shelters.',
        'Hydrate with water and electrolytes, apply cool wet cloths, and check on vulnerable family or neighbors.',
        'If heat stroke signs appear (confusion, hot dry skin, fainting), call 112 immediately.',
      ],
    },
  },
  flood: {
    1: {
      tr: ['Belirgin bir sel veya su baskını riski öngörülmüyor; yerel hava tahminlerini takip edin.'],
      en: ['No significant flood risk is currently indicated; continue monitoring local forecasts.'],
    },
    2: {
      tr: [
        'Kısa süreli su birikintilerine karşı alt geçitlerde ve eğimli yollarda dikkatli olun.',
        'Balkon ve bahçe giderlerinin açık olduğundan emin olun.',
      ],
      en: [
        'Watch for localized road ponding in underpasses and low-lying drainage areas.',
        'Ensure balcony, roof, and yard drains are clear of debris.',
      ],
    },
    3: {
      tr: [
        'Dere yatakları, kuru vadi tabanları ve su tutan alt geçitlerden uzak durun.',
        'Su basmış yollardan araçla veya yürüyerek geçmeyin.',
        'MGM ve AFAD resmi uyarılarını yakından takip edin.',
      ],
      en: [
        'Stay away from streambeds, dry gullies, and flood-prone underpasses.',
        'Never walk or drive through flooded roadways ("Turn Around, Don\'t Drown").',
        'Monitor official meteorological and civil-defense flood alerts closely.',
      ],
    },
    4: {
      tr: [
        'Yüksek sel ve ani taşkın riski: zorunlu olmayan seyahatleri erteleyin.',
        'Bodrum ve giriş katlardaki değerli eşyaları, ilaçları ve elektrikli cihazları yüksek seviyelere alın.',
        'Resmi tahliye veya sığınma duyurularına hazır olun; acil çantanızı ve telefon şarjınızı hazırlayın.',
      ],
      en: [
        'High flood and flash-flood risk: postpone non-essential travel.',
        'Move essentials, medications, and electrical devices above basement or ground-floor levels.',
        'Prepare an emergency kit, keep phones charged, and be ready to follow official evacuation orders.',
      ],
    },
    5: {
      tr: [
        'Aşırı sel tehlikesi: dere kenarlarını, bodrumları ve su baskını riskli zemin katları derhal terk edip yüksek güvenli alanlara geçin.',
        'Hareketli sel suyuna kesinlikle girmeyin; elektrik panolarına ve ıslak prizlere yaklaşmayın.',
        'Hayati tehlike veya mahsur kalma durumunda derhal 112 ile iletişime geçin.',
      ],
      en: [
        'Extreme flood danger: immediately move from basements, riverbanks, and flood-prone ground floors to higher ground.',
        'Never enter moving floodwater and stay away from energized electrical panels or downed lines.',
        'If trapped or in immediate danger, call 112 without delay.',
      ],
    },
  },
  air: {
    1: {
      tr: ['Dış ortam hava kalitesi genel nüfus için uygundur; açık hava aktiviteleri yapılabilir.'],
      en: ['Outdoor air quality is generally favorable for normal outdoor activities.'],
    },
    2: {
      tr: [
        'Hava kalitesi orta düzeyde; solunum hassasiyeti olanlar yoğun açık hava eforunu azaltmayı değerlendirebilir.',
        'Pencereleri trafiğin düşük olduğu saatlerde kısa süreli havalandırma için açın.',
      ],
      en: [
        'Air quality is moderate; people with respiratory sensitivity may consider reducing prolonged heavy outdoor exertion.',
        'Ventilate indoors briefly during lower-traffic hours when outdoor levels are cleaner.',
      ],
    },
    3: {
      tr: [
        'Hassas gruplar (çocuklar, yaşlılar, astım/KOAH veya kalp hastalığı olanlar) dış ortamda uzun süreli eforu sınırlamalıdır.',
        'Yoğun trafik arterlerinden uzak durun; mümkünse dışarıda iyi oturan N95/FFP2 maske kullanın.',
      ],
      en: [
        'Sensitive groups (children, older adults, and people with asthma, COPD, or heart disease) should limit prolonged outdoor exertion.',
        'Avoid busy traffic corridors and consider wearing a well-fitting N95/FFP2 respirator outdoors.',
      ],
    },
    4: {
      tr: [
        'Sağlıksız hava kalitesi: herkes açık hava egzersizlerini azaltmalı, hassas gruplar kapalı ortamda kalmalıdır.',
        'Pencereleri ve dış hava menfezlerini kapalı tutun; varsa HEPA hava temizleyiciyi yüksek kademede çalıştırın.',
        'Dışarı çıkmanız gerekirse N95/FFP2 maske takın.',
      ],
      en: [
        'Unhealthy air quality: everyone should reduce outdoor exertion, and sensitive groups should remain indoors.',
        'Keep windows and exterior vents closed, and run a HEPA air purifier if available.',
        'Wear a well-fitting N95/FFP2 respirator if outdoor travel is necessary.',
      ],
    },
    5: {
      tr: [
        'Çok sağlıksız / tehlikeli hava kalitesi: tüm açık hava aktivitelerinden kaçının ve temiz filtrelenmiş iç mekanda kalın.',
        'Kapı ve pencere boşluklarını kapatın; iç mekanda duman oluşturan (sigara, tütsü, açık alev) kaynaklardan kaçının.',
        'Nefes darlığı, göğüs sıkışması veya şiddetli öksürük gelişirse tıbbi yardım alın veya 112 ile iletişime geçin.',
      ],
      en: [
        'Very unhealthy / hazardous air quality: avoid all outdoor physical activity and stay in a filtered indoor room.',
        'Seal doors and windows and avoid indoor smoke sources (candles, incense, unvented combustion).',
        'Seek medical care or call 112 if shortness of breath, chest tightness, or severe coughing develops.',
      ],
    },
  },
  storm: {
    1: {
      tr: ['Şiddetli fırtına koşulları beklenmiyor; rutin hava durumunu takip edebilirsiniz.'],
      en: ['No severe storm conditions are currently indicated; continue normal routines.'],
    },
    2: {
      tr: [
        'Kuvvetli rüzgar hamlelerine karşı balkon ve bahçedeki hafif eşyaları sabitleyin.',
        'Açık alanlarda ani hava değişimlerine karşı hazırlıklı olun.',
      ],
      en: [
        'Secure loose lightweight objects on balconies, yards, or construction areas against gusty winds.',
        'Stay alert for rapid local weather changes during outdoor activities.',
      ],
    },
    3: {
      tr: [
        'Kuvvetli fırtına ve gök gürültülü sağanak olasılığı: açık alanlardan, ağaç altlarından ve yüksek noktalardan uzak durun.',
        'Gök gürültüsü duyulduğunda kapalı ve güvenli bir binaya geçin; MGM/resmi uyarıları takip edin.',
      ],
      en: [
        'Strong storm and thunderstorm potential: avoid open fields, isolated trees, and exposed ridges.',
        'Move inside a sturdy enclosed building when thunder is heard and monitor official warnings.',
      ],
    },
    4: {
      tr: [
        'Şiddetli fırtına / dolu / yıkıcı rüzgar ortamı: dışarı çıkmayın, pencerelerden uzak iç bölümlerde kalın.',
        'Çatı, tabela, inşaat iskelesi ve devrilebilecek ağaçların yakınında park etmeyin ve yürümeyin.',
        'Elektrik kesintisine karşı el feneri ve şarjlı cihazları hazır tutun.',
      ],
      en: [
        'Severe storm, hail, or damaging wind environment: stay indoors away from windows.',
        'Stay clear of scaffolding, signage, loose roofs, and tall trees; avoid non-essential driving.',
        'Prepare flashlights and charged power banks for potential power outages.',
      ],
    },
    5: {
      tr: [
        'Aşırı şiddetli fırtına / destekleyici hortum ortamı: derhal sağlam bir binanın alt kat, penceresiz iç odasına sığının.',
        'Mobil yapılar, araçlar ve cam cepheli alanlardan uzak durun; resmi acil uyarıları anlık izleyin.',
        'Yaralanma, kopmuş enerji hattı veya yapısal tehlike durumunda derhal 112 ile iletişime geçin.',
      ],
      en: [
        'Extreme severe-storm / supportive tornado environment: immediately shelter in an interior windowless room on the lowest sturdy floor.',
        'Avoid mobile structures, glass facades, and vehicles; follow official emergency warnings continuously.',
        'Report injuries, downed power lines, or structural collapse to 112 immediately.',
      ],
    },
  },
};

function getVulnerabilitySpecificAdvice(
  hazard: HazardId,
  level: RiskLevel,
  profile: PersonalProfile | null | undefined,
  language: LanguageCode,
): string[] {
  if (!profile || level <= 1) {
    return [];
  }

  const extras: string[] = [];
  const conditions = new Set((profile.chronicConditions ?? []).map((c) => c.toLowerCase()));
  const hasRespiratory =
    conditions.has('asthma') ||
    conditions.has('copd') ||
    conditions.has('respiratory') ||
    profile.respiratorySensitivity === true;
  const hasCardio =
    conditions.has('cardiovascular') ||
    conditions.has('hypertension') ||
    profile.cardiovascularSensitivity === true;

  if (hazard === 'heat') {
    if (profile.outdoorWorkerOrAthlete) {
      extras.push(
        language === 'tr'
          ? 'Açık hava çalışanı/sporcu: saatlik gölge dinlenme molaları planlayın ve WBGT/sıcaklık yükseldikçe iş temposunu düşürün.'
          : 'Outdoor worker/athlete: schedule regular shade rest breaks each hour and reduce work/exercise intensity as WBGT rises.',
      );
    }
    if (profile.thermoregulationMedication || hasCardio || profile.ageBand === '75_plus') {
      extras.push(
        language === 'tr'
          ? 'Isı hassasiyeti/ilaç kullanımı: serin ortamda kalın, tek başınıza uzun süre kalmamaya çalışın ve reçeteli ilaç planınızı aksatmayın.'
          : 'Heat sensitivity/medication: stay in a cool room, arrange check-ins with a companion, and keep prescribed medication routines consistent.',
      );
    }
    if (profile.hasAirConditioning === false && level >= 3) {
      extras.push(
        language === 'tr'
          ? 'Evde klima yoksa belediye serinleme alanlarını, kütüphaneleri veya klimalı kamusal alanları günün en sıcak saatlerinde değerlendirin.'
          : 'Without home air conditioning, plan to spend the hottest hours at a cooled public space, library, or community cooling center.',
      );
    }
  }

  if (hazard === 'air') {
    if (profile.heatingFuel === 'wood' || profile.heatingFuel === 'coal') {
      extras.push(
        language === 'tr'
          ? 'Katı yakıtlı (odun/kömür) soba kullanımı iç mekan PM2.5 düzeyini artırabilir: baca çekişini kontrol edin, yanma sırasında düzenli havalandırma ve mümkünse HEPA filtre kullanın.'
          : 'Indoor wood/coal heating elevates indoor PM2.5 even when outdoor air is clean: inspect flue draft, ventilate safely, and run a HEPA filter if available.',
      );
    }
    if (hasRespiratory && level >= 2) {
      extras.push(
        language === 'tr'
          ? 'Solunum hassasiyeti: kurtarıcı inhalerinizi/ilaçlarınızı yanınızda bulundurun ve semptom artışı için önceden hazırladığınız eylem planına uyun.'
          : 'Respiratory sensitivity: keep rescue inhalers/medications readily accessible and follow your personal action plan if symptoms worsen.',
      );
    }
  }

  if (hazard === 'flood') {
    if (
      profile.floorLevel === 'basement' ||
      profile.floorLevel === 'ground' ||
      profile.dwellingType === 'basement' ||
      (typeof profile.floorLevel === 'number' && profile.floorLevel <= 0)
    ) {
      extras.push(
        language === 'tr'
          ? 'Bodrum/zemin kat uyarısı: su girişi belirtisinde üst katlara çıkın; su basmış bodruma kesinlikle inmeyin.'
          : 'Basement/ground-floor precaution: move to an upper floor at the first sign of water intrusion and never enter a flooded basement.',
      );
    }
    if (profile.mobilityLimit && level >= 3) {
      extras.push(
        language === 'tr'
          ? 'Hareket kısıtlılığı: tahliye veya destek gerekebilecek durumlar için yakınlarınızla ve yerel destek hattıyla erken iletişim kurun.'
          : 'Mobility support: coordinate early with family, caregivers, or local assistance services in case evacuation becomes necessary.',
      );
    }
  }

  if (hazard === 'storm') {
    if (profile.dwellingType === 'mobile' || profile.dwellingType === 'informal') {
      extras.push(
        language === 'tr'
          ? 'Hafif/mobil yapı uyarısı: fırtına yaklaşmadan önce betonarme sağlam bir sığınak binasına geçin.'
          : 'Mobile/lightweight dwelling precaution: relocate to a sturdy reinforced building before severe storm arrival.',
      );
    }
    if (profile.hasBackupPower === false && level >= 4) {
      extras.push(
        language === 'tr'
          ? 'Yedek güç yok: telefonları, taşınabilir şarj cihazlarını ve varsa tıbbi cihaz bataryalarını fırtına öncesi tam şarj edin.'
          : 'No backup power: fully charge phones, power banks, and any essential medical-device batteries ahead of the storm.',
      );
    }
  }

  return extras;
}

/**
 * Returns deterministic, rule-based public-health advice items tailored to
 * `hazard × level × vulnerability`, ALWAYS accompanied by the localized 112
 * emergency disclaimer.
 */
export function getHazardAdvice(
  hazard: HazardId,
  level: RiskLevel | null,
  profile?: PersonalProfile | null,
  language: LanguageCode = 'tr',
): HazardAdviceResult {
  const disclaimer = getEmergencyDisclaimer(language);

  if (level === null) {
    return {
      items: [
        language === 'tr'
          ? 'Bu tehlike için güncel veri mevcut değil; yerel resmi meteoroloji ve AFAD duyurularını takip edin.'
          : 'Current data is unavailable for this hazard; follow local official meteorological and civil-defense announcements.',
      ],
      disclaimer,
    };
  }

  const baseItems = [...BASE_ADVICE[hazard][level][language]];
  const extraItems = getVulnerabilitySpecificAdvice(hazard, level, profile, language);

  return {
    items: [...baseItems, ...extraItems],
    disclaimer,
  };
}

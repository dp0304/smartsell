// Compliance flags (phase1-design E59). A small dataset of well-known product rules by product trait and market, and a
// keyword check of marketing claims. A flag names what to look into and where the rule comes from. It is not a legal
// opinion, it is not complete, and no flag never means "safe or lawful to sell".

export const COMPLIANCE_TRAITS = ['food_contact', 'radio', 'mains_powered', 'lithium_battery', 'electronics', 'children', 'toy', 'cosmetic', 'textile',
  'pet', 'pet_food', 'chemical', 'connected', 'health_claim', 'antimicrobial_claim', 'eco_claim'] as const;
export type ComplianceTrait = typeof COMPLIANCE_TRAITS[number];
export const COMPLIANCE_MARKETS = ['US', 'EU', 'UK'] as const;
export type ComplianceMarket = typeof COMPLIANCE_MARKETS[number];

export interface ComplianceFlag {
  id: string; market: string; trait: ComplianceTrait | 'general' | 'claim'; regime: string;
  /** What to look into, in the owner's language (繁體中文) and for the Agent (English). */
  check_zh: string; check_en: string;
  /** Claim flags only: the phrase is in the listing draft (also true when it was first found among the claims). */
  in_listing?: boolean;
  /** The claim text that raised it (claim flags only). */
  matched?: string;
}

type Rule = [trait: ComplianceTrait | 'general', market: ComplianceMarket, regime: string, zh: string, en: string];

const RULES: readonly Rule[] = [
  ['general', 'US', 'Consumer Product Safety Act (CPSC)', '一般消費品由 CPSC 管理：確認這類產品有沒有強制標準，以及出問題時的通報義務。', 'CPSC covers consumer products: check for a mandatory standard for this product type and the duty to report hazards.'],
  ['general', 'US', 'California Proposition 65', '銷往加州時，確認材料是否含 Prop 65 清單上的物質、需不需要警語。', 'Selling into California: check materials against the Prop 65 list and whether a warning is needed.'],
  ['general', 'EU', 'General Product Safety Regulation (EU) 2023/988', '歐盟要求有設在歐盟的負責經濟營運者、風險評估、可追溯資訊與標示。', 'The EU needs a responsible economic operator established in the EU, a risk assessment, traceability details and labelling.'],
  ['general', 'EU', 'REACH (EC) 1907/2006', '確認材料不含受限物質，高度關注物質（SVHC）超過門檻時有告知義務。', 'Check materials against restricted substances and the duty to inform about SVHCs above the threshold.'],
  ['general', 'UK', 'General Product Safety Regulations 2005', '英國要求產品安全、可追溯，並標示製造商或進口商資訊。', 'Great Britain requires a safe, traceable product labelled with the manufacturer or importer.'],
  ['food_contact', 'US', 'FDA food contact (21 CFR 170–199)', '接觸食物或飲水的材料要符合 FDA 食品接觸物質規定，請向工廠要符合聲明與測試報告。', 'Materials touching food or drinking water must meet FDA food-contact rules: ask the factory for a declaration and test reports.'],
  ['food_contact', 'EU', 'Food contact Regulation (EC) 1935/2004; plastics (EU) No 10/2011', '食品接觸材料需符合規定、有符合聲明（DoC）與遷移測試，並可追溯。', 'Food-contact materials need a declaration of compliance, migration testing and traceability.'],
  ['food_contact', 'UK', 'Materials and Articles in Contact with Food Regulations', '英國沿用食品接觸材料規定，需要符合聲明與測試。', 'Great Britain keeps food-contact material rules: a declaration of compliance and testing.'],
  ['radio', 'US', 'FCC Part 15', '有藍牙、Wi-Fi 等無線功能的產品要有 FCC 授權（認證或 SDoC）與標示。', 'Products with Bluetooth, Wi-Fi or other radios need FCC equipment authorisation (certification or SDoC) and labelling.'],
  ['radio', 'EU', 'Radio Equipment Directive 2014/53/EU', '無線產品要符合 RED 並貼 CE 標誌，備妥技術文件與符合聲明。', 'Radio products must meet the RED with CE marking, a technical file and a declaration of conformity.'],
  ['radio', 'UK', 'Radio Equipment Regulations 2017', '英國的無線設備規定，需要 UKCA 或被承認的 CE 標誌與技術文件。', 'UK radio equipment rules: UKCA or recognised CE marking and a technical file.'],
  ['mains_powered', 'US', 'NRTL safety listing (UL / ETL)', '插電產品的 NRTL（UL、ETL）安全認證不是每一類都有聯邦強制規定，但通路、保險與部分地方法規會要求，請確認這類產品的情況。', 'An NRTL (UL, ETL) safety listing is not a federal requirement for every mains-powered product, but retailers, insurers and some local codes ask for it: check what applies to this product type.'],
  ['mains_powered', 'EU', 'Low Voltage Directive 2014/35/EU; EMC Directive 2014/30/EU', '插電產品要符合低電壓與電磁相容指令並貼 CE 標誌。', 'Mains-powered products must meet the Low Voltage and EMC directives with CE marking.'],
  ['mains_powered', 'UK', 'Electrical Equipment (Safety) Regulations 2016', '英國的電氣安全規定，另需英規插頭。', 'UK electrical safety rules, and a UK plug.'],
  ['electronics', 'US', 'FCC Part 15 (unintentional radiators)', '沒有無線功能的電子產品也可能屬於 FCC Part 15 的非意圖發射體。', 'Electronics without a radio can still fall under FCC Part 15 as unintentional radiators.'],
  ['electronics', 'EU', 'EMC 2014/30/EU; RoHS 2011/65/EU; WEEE 2012/19/EU', '電子產品要符合 EMC 與 RoHS，並在銷售國登記 WEEE 回收責任。', 'Electronics must meet EMC and RoHS, and WEEE producer registration applies in each country of sale.'],
  ['electronics', 'UK', 'Electromagnetic Compatibility Regulations 2016; UK RoHS', '英國的 EMC 與 RoHS 規定。', 'UK EMC and RoHS rules.'],
  ['lithium_battery', 'US', 'UN 38.3 transport testing; 49 CFR', '鋰電池運輸前要有 UN 38.3 測試摘要，空運、海運各有包裝與標示規定。', 'Lithium batteries need a UN 38.3 test summary before shipping; air and sea have packing and labelling rules.'],
  ['lithium_battery', 'EU', 'Batteries Regulation (EU) 2023/1542; UN 38.3', '歐盟電池法規有標示、可拆卸與生產者責任要求，運輸仍需 UN 38.3。', 'The EU Batteries Regulation sets labelling, removability and producer-responsibility duties; transport still needs UN 38.3.'],
  ['lithium_battery', 'UK', 'UN 38.3; UK batteries regulations', '運輸需要 UN 38.3，英國另有電池生產者責任。', 'UN 38.3 for transport, plus UK battery producer responsibility.'],
  ['children', 'US', "CPSIA (children's products)", '設計給 12 歲以下兒童的產品要經 CPSC 認可的實驗室測試、出具兒童產品證書（CPC）並有追蹤標籤。', "Products for children 12 and under need testing at a CPSC-accepted lab, a Children's Product Certificate and a tracking label."],
  ['children', 'EU', 'General Product Safety Regulation; REACH Annex XVII', '兒童用品要特別評估小零件、繩帶與化學物質限制（例如鄰苯二甲酸酯）。', "Children's products need a risk assessment for small parts, cords and restricted chemicals such as phthalates."],
  ['children', 'UK', 'General Product Safety Regulations 2005', '兒童用品在英國同樣要評估小零件與化學物質風險。', "Children's products need the same small-part and chemical risk assessment in Great Britain."],
  ['toy', 'US', 'ASTM F963 (mandatory under CPSIA)', '玩具要符合 ASTM F963，並依 CPSIA 做第三方測試。', 'Toys must meet ASTM F963 with third-party testing under CPSIA.'],
  ['toy', 'EU', 'Toy Safety Directive 2009/48/EC (EN 71)', '玩具要符合玩具安全指令與 EN 71 並貼 CE 標誌。', 'Toys must meet the Toy Safety Directive and EN 71 with CE marking.'],
  ['toy', 'UK', 'Toys (Safety) Regulations 2011', '英國玩具安全規定，需要 UKCA 或被承認的 CE 標誌。', 'UK toy safety rules: UKCA or recognised CE marking.'],
  ['cosmetic', 'US', 'FDA cosmetics (MoCRA)', '化妝品要做設施登記與產品列名、標示成分，並有不良事件通報責任。', 'Cosmetics need facility registration, product listing, ingredient labelling and adverse-event reporting.'],
  ['cosmetic', 'EU', 'Cosmetics Regulation (EC) No 1223/2009', '化妝品要有歐盟境內的負責人、產品安全報告，並在 CPNP 通報。', 'Cosmetics need a responsible person in the EU, a product safety report and CPNP notification.'],
  ['cosmetic', 'UK', 'UK Cosmetics Regulation', '英國要有英國境內的負責人，並在 SCPN 通報。', 'Great Britain needs a UK responsible person and SCPN notification.'],
  ['textile', 'US', 'Textile Fiber Products Identification Act; flammability (16 CFR 1610)', '紡織品要標示纖維成分、產地與負責廠商，服飾另有易燃性標準。', 'Textiles need fibre content, origin and business identity labels; clothing has flammability standards.'],
  ['textile', 'EU', 'Textile Regulation (EU) No 1007/2011', '紡織品要用銷售國語言標示纖維成分。', 'Textiles need fibre composition labels in the language of each country of sale.'],
  ['textile', 'UK', 'Textile Products (Labelling and Fibre Composition) Regulations 2012', '英國的紡織品纖維成分標示規定。', 'UK textile fibre composition labelling.'],
  ['pet', 'US', 'CPSC general safety; state rules', '寵物用品沒有專屬的聯邦標準，但仍要評估吞食、勒纏與材料毒性風險；不得宣稱治療效果。', 'Pet products have no dedicated federal standard: still assess choking, strangulation and material toxicity; make no treatment claims.'],
  ['pet', 'EU', 'General Product Safety Regulation (EU) 2023/988', '寵物用品適用一般產品安全規定：評估吞食、勒纏與材料風險。', 'Pet products fall under general product safety: assess choking, strangulation and material risks.'],
  ['pet', 'UK', 'General Product Safety Regulations 2005', '寵物用品適用一般產品安全規定。', 'Pet products fall under general product safety.'],
  ['pet_food', 'US', 'FDA animal food; AAFCO model labelling', '寵物食品與零食由 FDA 管理，標示通常依各州採用的 AAFCO 範本。', 'Pet food and treats are regulated by the FDA; labels follow the AAFCO model rules states adopt.'],
  ['pet_food', 'EU', 'Feed marketing Regulation (EC) No 767/2009', '寵物食品屬於飼料：有標示、成分與設施登記規定。', 'Pet food is feed: labelling, composition and establishment registration rules apply.'],
  ['pet_food', 'UK', 'UK animal feed regulations', '英國的飼料與寵物食品標示、成分規定。', 'UK feed and pet food labelling and composition rules.'],
  ['chemical', 'US', 'Federal Hazardous Substances Act; OSHA HazCom (SDS)', '液體、凝膠、噴霧等化學品要評估危害標示，並備妥安全資料表（SDS）。', 'Liquids, gels and sprays need hazard labelling assessed and a safety data sheet.'],
  ['chemical', 'EU', 'CLP Regulation (EC) No 1272/2008; REACH', '混合物要依 CLP 分類、標示與包裝，並備妥安全資料表。', 'Mixtures need CLP classification, labelling and packaging, and a safety data sheet.'],
  ['chemical', 'UK', 'GB CLP; UK REACH', '英國的化學品分類標示（GB CLP）與 UK REACH。', 'GB CLP classification and labelling, and UK REACH.'],
  ['connected', 'US', 'FTC Act (security and privacy claims); COPPA for children', '連網產品要有合理的資安與隱私做法；面向兒童時適用 COPPA。', 'Connected products need reasonable security and privacy practices; COPPA applies when aimed at children.'],
  ['connected', 'EU', 'GDPR; Radio Equipment Directive cybersecurity requirements', '連網產品處理個資適用 GDPR，無線設備另有資安要求。', 'Connected products processing personal data fall under GDPR; radio equipment has cybersecurity requirements.'],
  ['connected', 'UK', 'Product Security and Telecommunications Infrastructure Act 2022', '英國要求消費性連網產品不得使用通用預設密碼、要公開漏洞通報方式與安全更新期限。', 'UK consumer connectable products: no universal default passwords, a vulnerability disclosure contact and a stated security-update period.'],
  ['health_claim', 'US', 'FDA (drug / medical device); FTC substantiation', '宣稱治療、預防或診斷疾病，產品可能被當成藥品或醫療器材；其他健康宣稱要有科學依據。', 'Claims to treat, prevent or diagnose disease can make the product a drug or medical device; other health claims need substantiation.'],
  ['health_claim', 'EU', 'Medical Devices Regulation (EU) 2017/745; Unfair Commercial Practices Directive', '醫療用途的宣稱會讓產品落入醫療器材法規。', 'A medical purpose claim brings the product under the medical devices rules.'],
  ['health_claim', 'UK', 'UK Medical Devices Regulations 2002; CAP Code', '醫療宣稱受醫療器材法規與廣告守則限制。', 'Medical claims are limited by the medical devices rules and the advertising code.'],
  ['antimicrobial_claim', 'US', 'EPA FIFRA', '宣稱抗菌、殺菌、除黴，產品可能要依 FIFRA 向 EPA 登記。', 'Claims to kill or control germs, bacteria or mould can require EPA registration under FIFRA.'],
  ['antimicrobial_claim', 'EU', 'Biocidal Products Regulation (EU) No 528/2012', '抗菌宣稱可能讓產品成為「經處理物品」或殺生物產品，有活性物質與標示規定。', 'Antimicrobial claims can make it a treated article or biocidal product, with active-substance and labelling rules.'],
  ['antimicrobial_claim', 'UK', 'GB Biocidal Products Regulation', '英國的殺生物產品規定。', 'GB biocidal products rules.'],
  ['eco_claim', 'US', 'FTC Green Guides', '「環保」「可生物分解」等宣稱要具體並有證據。', 'Claims such as eco-friendly or biodegradable must be specific and substantiated.'],
  ['eco_claim', 'EU', 'Empowering Consumers Directive (EU) 2024/825', '歐盟限制沒有依據的籠統環保宣稱。', 'The EU restricts generic environmental claims without proof.'],
  ['eco_claim', 'UK', 'CMA Green Claims Code', '英國的綠色宣稱守則：宣稱要真實、清楚、有依據。', 'UK Green Claims Code: claims must be truthful, clear and substantiated.'],
];

/** Phrases in a claim or listing that usually need proof or change which rules apply. ASCII and CJK, matched case-insensitively. */
const CLAIM_PATTERNS: readonly [id: string, pattern: RegExp, zh: string, en: string][] = [
  ['medical', /\b(cures?|treats?|heals?|prevents? (?:disease|illness|infection)|diagnos\w+|relieves? (?:pain|anxiety|arthritis))\b|治療|治癒|療效|預防疾病|預防感染|消炎|止痛/i,
    '治療或預防疾病的宣稱會讓產品被當成藥品或醫療器材。', 'A claim to treat or prevent a condition can make the product a drug or medical device.'],
  ['antimicrobial', /\b(anti-?bacterial|anti-?microbial|kills? (?:\d+(?:\.\d+)?% of )?(?:germs|bacteria|viruses)|sanitiz\w+|disinfect\w+|anti-?mould|anti-?mold)\b|抗菌|殺菌|除菌|防黴|消毒/i,
    '抗菌、殺菌宣稱可能要登記，而且要有測試報告。', 'Antimicrobial claims can need registration and need test reports.'],
  ['absolute_safety', /\b(100% safe|completely safe|non-?toxic|chemical-?free|hypoallergenic|bpa-?free|food-?grade|vet(?:erinarian)?[- ](?:approved|recommended)|clinically proven|dermatologist[- ]tested)\b|無毒|零化學|食品級|獸醫推薦|臨床證實|不含雙酚|絕對安全/i,
    '這類安全或認可宣稱要有對應的測試報告或書面依據。', 'Safety and endorsement claims like this need a matching test report or written proof.'],
  ['approval', /\b(fda[- ]approved|fda[- ]certified|ce[- ]certified|fcc[- ]approved)\b|FDA\s*認證|FDA\s*核准|通過\s*CE/i,
    '「FDA 核准／認證」這類說法多半不正確：多數產品只是「符合規定」，不是被核准。', '"FDA approved / certified" is usually wrong: most products comply with rules rather than being approved.'],
  ['eco', /\b(eco-?friendly|biodegradable|compostable|sustainable|carbon[- ]neutral|zero[- ]waste|recyclable)\b|環保|可生物分解|可堆肥|永續|碳中和|可回收/i,
    '環保宣稱要具體（哪個部分、什麼條件下）並有證據。', 'Environmental claims must be specific (which part, under what conditions) and proven.'],
  ['performance', /\b(waterproof|unbreakable|indestructible|lifetime guarantee|lasts? (?:a|one|\d+) years?|chew-?proof)\b|防水|摔不壞|咬不壞|終身保固|永久/i,
    '性能宣稱要有測試條件與結果（例如防水等級）。', 'Performance claims need the test conditions and results (for example a water-resistance rating).'],
];

const known = (market: string): market is ComplianceMarket => (COMPLIANCE_MARKETS as readonly string[]).includes(market);

export interface ClaimText { source: 'claim' | 'listing'; text: string }

/** The flags for these traits in these markets, plus one per risky phrase found in the claims and the listing. */
export function complianceFlags(traits: readonly ComplianceTrait[], markets: readonly string[], claims: readonly ClaimText[]): ComplianceFlag[] {
  const flags: ComplianceFlag[] = [];
  const wanted = new Set<string>(['general', ...traits]);
  for (const market of markets) {
    if (!known(market)) {
      flags.push({ id: `no_rules:${market}`, market, trait: 'general', regime: 'not covered',
        check_zh: `SmartSell 沒有 ${market} 的規則資料，這個市場的法規要另外查。`, check_en: `SmartSell has no rules for ${market}: look into this market's regulations separately.` });
      continue;
    }
    RULES.filter(rule => rule[1] === market && wanted.has(rule[0])).forEach(([trait, , regime, zh, en], index) => {
      flags.push({ id: `${market}:${trait}:${index}`, market, trait, regime, check_zh: zh, check_en: en });
    });
  }
  // One flag per kind of phrase: a phrase flagged among the claims is not listed again for the listing (E61), it is
  // only marked as being in the listing too. A phrase the listing uses on its own is a 'listing text' flag.
  const seen = new Map<string, ComplianceFlag>();
  for (const claim of claims) {
    for (const [id, pattern, zh, en] of CLAIM_PATTERNS) {
      const match = pattern.exec(claim.text);
      if (!match) continue;
      const key = `${id}:${match[0].toLowerCase()}`;
      const earlier = seen.get(key);
      if (earlier) { if (claim.source === 'listing') earlier.in_listing = true; continue; }
      const flag: ComplianceFlag = { id: `claim:${id}:${flags.length}`, market: 'all', trait: 'claim', regime: claim.source === 'listing' ? 'listing text' : 'marketing claim',
        check_zh: zh, check_en: en, matched: match[0], ...(claim.source === 'listing' && { in_listing: true }) };
      seen.set(key, flag);
      flags.push(flag);
    }
  }
  return flags;
}

export const COMPLIANCE_DISCLAIMER = {
  zh: '合規提示只告訴你該查什麼。它不是法律意見、也不完整，沒有提示不代表產品可以安全、合法地銷售。開賣前請找熟悉目標市場的專業人士確認。',
  en: 'Compliance flags tell you what to look into. They are not a legal opinion, they are not complete, and no flag does not mean the product is safe or lawful to sell. Check with someone qualified in the target market before selling.',
};

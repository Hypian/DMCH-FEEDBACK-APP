const $ = (id) => document.getElementById(id);
const P = (s) => s.split('|').map((x) => x.split('~'));
const T3 = (s) => s.split('~');
const ld = (k, d) => {
  try {
    return JSON.parse(localStorage.getItem(k)) || d;
  } catch (e) {
    return d;
  }
};
const sv = (k, v) => {
  try {
    localStorage.setItem(k, JSON.stringify(v));
  } catch (e) { }
};
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/* Languages: add ['sw','Kiswahili'] here, IX.sw=3, and a 4th entry in every translation below */
const LG = [['rw', 'Kinyarwanda'], ['en', 'English'], ['fr', 'Français']];
const IX = { en: 0, fr: 1, rw: 2 };
let S = { lang: 'en', a: {} }, i = 0, tab = 'stats';
let answerTimer = null, submitting = false, progressTimer = null;
let feedbackResponses = [];
let dashboardFeedbackTimer = null;
let dashboardFeedbackRefreshInProgress = false;
let departmentsLoaded = false;
let adminSession = null;
let adminLoading = false;
let adminDataLoaded = false;
let adminError = '';
let adminDirectory = [];
let activeUsers = [];
let managedUsers = [];
let editingUserPhone = null;
let pendingFeedbackDeleteId = null;
let userManagementLoading = false;
let userManagementLoaded = false;
let userManagementError = '';
let auditEntries = [];
let auditLoading = false;
let auditLoaded = false;
let auditError = '';
let auditRefreshInProgress = false;
let feedbackAlerts = [];
let feedbackAlertFilter = 'all';
let alertContacts = [];
let alertContactsLoading = false;
let alertContactsLoaded = false;
let alertContactsError = '';
let showAddContactModal = false;
let dashboardAssignees = [];
let activeDetailFeedbackId = null;
let activeDetailDisplayNum = null;
let feedbackFollowUpFilter = 'all'; // 'all', 'with_phone', 'pending', 'discussed', 'sent'
let followUpBusy = false;
const g = (a) => a[IX[S.lang]] || a[0];
const uiCraft = () => (typeof window !== 'undefined' && window.dmcUI) || null;
const API_ORIGIN = typeof window === 'undefined'
  ? ''
  : String(window.DMC_API_ORIGIN || '').replace(/\/+$/, '');

const COLD_START_RETRY_STATUSES = new Set([502, 503, 504, 520, 522, 524]);
const COLD_START_DELAYS_MS = [2000, 3000, 4000, 5000, 6000];
let serverWarmupSent = false;

function warmupServer() {
  if (serverWarmupSent) return;
  if (typeof window === 'undefined' || location.hash === '#admin' || isAppOffline() || loadCompletion()) return;
  serverWarmupSent = true;
  fetch(`${API_ORIGIN}/api/health`, {
    method: 'GET',
    cache: 'no-store',
    credentials: 'include'
  }).catch(() => { });
}

function isColdStartRetryable(error) {
  if (isAppOffline()) return false;
  if (error && typeof error.status === 'number') {
    return COLD_START_RETRY_STATUSES.has(error.status);
  }
  return true;
}

async function apiRequest(path, method = 'GET', body, options = {}) {
  const headers = {};
  if (body) {
    headers['Content-Type'] = 'application/json';
  }
  if (options.headers) {
    Object.assign(headers, options.headers);
  }
  if (options.background) {
    headers['x-background-poll'] = '1';
  }
  const canColdStartRetry = Boolean(options.coldStartRetry) && typeof window !== 'undefined';
  const retryDelays = Array.isArray(options.retryDelays) ? options.retryDelays : COLD_START_DELAYS_MS;
  const maxAttempts = canColdStartRetry ? retryDelays.length + 1 : 1;
  const trackActivity = !options.background;
  if (trackActivity) uiCraft()?.beginActivity();

  try {
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      let response;
      try {
        response = await fetch(`${API_ORIGIN}${path}`, {
          method,
          credentials: 'include',
          headers: Object.keys(headers).length > 0 ? headers : undefined,
          body: body ? JSON.stringify(body) : undefined
        });
      } catch (networkError) {
        if (isAppOffline()) {
          handleNetworkOffline();
          throw networkError;
        }
        if (attempt < maxAttempts && isColdStartRetryable(networkError)) {
          if (typeof options.onWaking === 'function') options.onWaking(attempt);
          await new Promise((resolve) => setTimeout(resolve, retryDelays[attempt - 1]));
          continue;
        }
        throw networkError;
      }
      if (networkState === 'offline') {
        handleNetworkOnline(true);
      }
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        const error = new Error(data?.message || data?.error || 'The server request failed.');
        error.status = response.status;
        error.code = data?.error || '';
        error.details = data;
        if (attempt < maxAttempts && isColdStartRetryable(error)) {
          if (typeof options.onWaking === 'function') options.onWaking(attempt);
          await new Promise((resolve) => setTimeout(resolve, retryDelays[attempt - 1]));
          continue;
        }
        if (response.status === 401) {
          const isExpired = data?.error === 'session_expired_inactivity';
          if (typeof window !== 'undefined' && window.DMC_SESSION_SYNC) {
            window.DMC_SESSION_SYNC.broadcast(isExpired ? 'SESSION_EXPIRED' : 'SESSION_LOGOUT', { reason: isExpired ? 'inactivity' : 'unauthorized' });
          }
          if (location.hash === '#admin' && isExpired) {
            stopDashboardFeedbackRefresh();
            adminSession = null;
            location.assign(`login.html?reason=inactivity&next=${encodeURIComponent('index.html#admin')}`);
          }
        }
        throw error;
      }
      return data;
    }
  } finally {
    if (trackActivity) uiCraft()?.endActivity();
  }
}
const U = {
  welcome: ['Welcome to DMC Hospital', 'Bienvenue à DMC Hospital', 'Murakaza neza kuri DMC Hospital'],
  pick: ['Choose your language', 'Choisissez votre langue', 'Hitamo ururimi'],
  introTitle: [
    'OUTPATIENT DEPARTMENT FEEDBACK QUESTIONNAIRE',
    'QUESTIONNAIRE DE SATISFACTION DU SERVICE DES CONSULTATIONS EXTERNES (OPD)',
    'GUKUSANYA IBITEKEREZO BY\'ABARWAYI BAJE KWIVUZA BATAHA (OPD)'
  ],
  introBody: [
    'Your feedback is important to us and will help us improve the quality of our services. Please take a moment to complete this short survey.',
    'Votre avis compte pour nous et nous aidera à améliorer la qualité de nos services. Merci de prendre un instant pour répondre à ce court questionnaire.',
    'Ibitekerezo byanyu n’ingirakamaro kuri twe kandi bizadufasha kunoza serivisi zacu. Turabasaba ngo muduhe akanya gato mu kuzuza uru rupapuro rwikusanyabitekerezo kuri serivise dutanga.'
  ],
  introNoticePrefix: ['N.B.:', 'N.B. :', 'Icyitonderwa:'],
  introNoticeBody: [
    'Your responses are anonymous and confidential',
    'Vos réponses sont anonymes et confidentielles',
    'Ibitekerezo byanyu n’ibanga kandi ntankurikizi cyangwa ingaruka bibagiraho'
  ],
  introNotice: [
    'N.B.: Your responses are anonymous and confidential',
    'N.B. : Vos réponses sont anonymes et confidentielles',
    'Icyitonderwa: Ibitekerezo byanyu n’ibanga kandi ntankurikizi cyangwa ingaruka bibagiraho'
  ],
  startSurvey: ['Start survey', 'Commencer le questionnaire', 'Tangira'],
  surveyProgress: ['Survey progress', 'Progression du questionnaire', 'Aho ugeze mu bibazo'],
  submittingTitle: ['Saving your survey', 'Enregistrement de votre questionnaire', 'Turimo kubika ibisubizo byawe'],
  submittingStep: ['Preparing your answers', 'Préparation de vos réponses', 'Gutegura ibisubizo byawe'],
  savingAnswers: ['Saving your answers securely…', 'Enregistrement sécurisé de vos réponses…', 'Turimo kubika ibisubizo byawe mu mutekano…'],
  submitting: ['Sending your survey securely…', 'Envoi sécurisé de votre questionnaire…', 'Turimo kohereza ibisubizo byawe mu mutekano…'],
  completionTitle: [
    'Thank you for choosing Dream Medical Center Hospital!',
    'Merci d’avoir choisi Dream Medical Center Hospital !',
    'MURAKOZE GUHITAMO DREAM MEDICAL CENTER HOSPITAL!'
  ],
  completionBody: [
    'Your feedback has been received.',
    'Votre avis a bien été reçu.',
    'Twakiriye ibitekerezo byanyu.'
  ],
  completedBadge: ['Submitted', 'Envoyé', 'Byoherejwe'],
  reviewEyebrow: ['A small favour', 'Une petite faveur', 'Ubusabe buto'],
  reviewTitle: [
    'We are so glad you had a good visit',
    'Nous sommes très heureux que votre visite se soit bien passée',
    'Twishimiye cyane ko mwanyuzwe na serivisi zacu'
  ],
  reviewBody: [
    'If you have a moment, would you kindly share your experience on Google? A few words from you can help another family find care they can trust, and it truly encourages our team.',
    'Si vous avez un instant, accepteriez-vous de partager votre expérience sur Google ? Quelques mots de votre part peuvent aider une autre famille à trouver des soins de confiance, et cela encourage sincèrement notre équipe.',
    'Niba mufite akanya gato, mwatugirira neza mukadusigira igitekerezo kuri Google? Amagambo make yanyu yafasha undi muryango kubona aho bivuriza bizeye, kandi bitera imbaraga ikipe yacu.'
  ],
  reviewButton: ['Share my experience on Google', 'Partager mon avis sur Google', 'Dusigire igitekerezo kuri Google'],
  reviewButtonHint: ['Takes less than a minute', 'Moins d’une minute', 'Bitwara munsi y’umunota umwe'],
  reviewThanks: [
    'Thank you so much for your kindness.',
    'Merci infiniment pour votre gentillesse.',
    'Murakoze cyane ku bugwaneza bwanyu.'
  ],
  reviewLater: ['Maybe another time', 'Peut-être une autre fois', 'Ahari ubutaha'],
  followUpEyebrow: ['We want to make this right', 'Nous voulons améliorer cela', 'Twifuza kubikosora'],
  followUpTitle: [
    'Would you like a follow-up update by SMS?',
    'Souhaitez-vous un suivi par SMS ?',
    'Wifuza ko tukumenyesha ibyavuyemo kuri SMS?'
  ],
  followUpBody: [
    'We are truly sorry your visit did not meet your expectations. If you wish, leave your mobile number below so our care committee can send you an SMS update once your concern has been reviewed and discussed.',
    'Nous sommes sincèrement désolés que votre visite n’ait pas répondu à vos attentes. Si vous le souhaitez, laissez votre numéro ci-dessous afin que notre comité puisse vous envoyer un SMS dès que votre préoccupation aura été examinée et discutée.',
    'Turisegura cyane kuba urugendo rwawe rutagenze uko wabyifuzaga. Nubishaka, siga nimero yawe ya telefoni hasi kugira ngo komite yacu ikoherereze ubutumwa bwa SMS ikibazo cyawe kimaze kwigwaho no kuganirwaho.'
  ],
  followUpLabel: [
    'Mobile phone number (optional)',
    'Numéro de téléphone mobile (facultatif)',
    'Nimero ya telefoni igendanwa (si ngombwa)'
  ],
  followUpPlaceholder: [
    'e.g. 0788123456',
    'ex. 0788123456',
    'urugero: 0788123456'
  ],
  followUpHint: [
    'Numbers only (078/079/072/073). Used solely to update you on this feedback.',
    'Chiffres uniquement (078/079/072/073). Utilisé uniquement pour votre suivi.',
    'Imibare gusa (078/079/072/073). Ikoreshwa gusa mu kukumenyesha ibyakozwe.'
  ],
  followUpSubmit: [
    'Save my number for SMS follow-up',
    'Enregistrer mon numéro pour le suivi SMS',
    'Bika nimero yanjye kugira ngo nzasubizwe kuri SMS'
  ],
  followUpSaving: ['Saving…', 'Enregistrement…', 'Turimo kubika…'],
  followUpSkip: ['No thanks, stay anonymous', 'Non merci, rester anonyme', 'Oya murakoze, reka bigume mu ibanga'],
  followUpSavedTitle: [
    'Follow-up number saved',
    'Numéro de suivi enregistré',
    'Nimero y’ubutumwa bwa SMS yabitswe'
  ],
  followUpSavedBody: [
    'Thank you. Once our hospital committee discusses your feedback, we will send you a follow-up SMS update.',
    'Merci. Dès que notre comité aura discuté de votre avis, nous vous enverrons un SMS de suivi.',
    'Murakoze. Komite y’ibitaro nimara kuganira ku kibazo cyanyu, tuzaboherereza ubutumwa bwa SMS bubamenyesha ibyakozwe.'
  ],
  followUpInvalidPhone: [
    'Please enter a valid mobile number using digits only (e.g. 0788123456 or 250788123456).',
    'Veuillez saisir un numéro mobile valide en chiffres uniquement (ex. 0788123456 ou 250788123456).',
    'Nyamuneka andika nimero ya telefoni yemewe ukoresheje imibare gusa (urugero: 0788123456 cyangwa 250788123456).'
  ],
  followUpSaveError: [
    'Could not save your phone number right now. Please check your connection and try again.',
    'Impossible d’enregistrer votre numéro pour le moment. Vérifiez votre connexion et réessayez.',
    'Ntitwashoboye kubika nimero yawe ubu. Reba umurongo wa interineti wongere ugerageze.'
  ],
  deviceStorageError: [
    'This browser could not save survey data. Enable site storage and try again.',
    'Ce navigateur n’a pas pu enregistrer les données du questionnaire. Autorisez le stockage du site et réessayez.',
    'Iyi browser ntiyashoboye kubika ibisubizo. Emera ububiko bw’urubuga wongere ugerageze.'
  ],
  connectionError: [
    'The feedback server is unavailable. Run npm start in the project folder, open the URL it prints (normally http://localhost:5173), and configure the required Neon settings in .env.',
    'Le serveur de commentaires est indisponible. Exécutez npm start dans le dossier du projet, ouvrez l’adresse affichée (normalement http://localhost:5173) et configurez les paramètres Neon requis dans .env.',
    'Seriveri yakira ibitekerezo ntiboneka. Koresha npm start muri dosiye y’umushinga, ufungure aderesi igaragazwa (akenshi http://localhost:5173), kandi ushyire amakuru asabwa ya Neon muri .env.'
  ],
  submitError: [
    'We could not save your feedback. Check your connection and try again.',
    'Nous n’avons pas pu enregistrer votre avis. Vérifiez votre connexion et réessayez.',
    'Ntitwashoboye kubika igitekerezo cyawe. Reba umurongo wa interineti wongere ugerageze.'
  ],
  retryHint: [
    'Your answers are still here. Check your connection, then try again.',
    'Vos réponses sont toujours là. Vérifiez votre connexion, puis réessayez.',
    'Ibisubizo byawe biracyahari. Reba umurongo wa interineti wongere ugerageze.'
  ],
  retrySubmit: ['Try saving again', 'Réessayer l’enregistrement', 'Ongera ugerageze kubika'],
  offlineTitle: [
    'No internet connection',
    'Pas de connexion Internet',
    'Nta murongo wa interineti uhari'
  ],
  offlineBody: [
    'Your progress is saved. Reconnect to continue or submit.',
    'Votre progression est enregistrée. Reconnectez-vous pour continuer ou envoyer.',
    'Ibisubizo byawe bibitswe. Ongera ufungure interineti kugira ngo ukomeze cyangwa wohereze.'
  ],
  offlineAdminBody: [
    'Waiting for internet connection to return…',
    'En attente du rétablissement de la connexion Internet…',
    'Turategereje ko umurongo wa interineti ugaruka…'
  ],
  offlineRetry: ['Retry', 'Réessayer', 'Gerageza'],
  offlineChecking: ['Checking…', 'Vérification…', 'Turimo kureba…'],
  onlineTitle: [
    'You’re back online',
    'Vous êtes de nouveau en ligne',
    'Wasubiye kuri interineti'
  ],
  onlineBody: [
    'Internet connection restored.',
    'Connexion Internet rétablie.',
    'Umurongo wa interineti wongeye gukora.'
  ],
  offlineStartError: [
    'No internet connection. Please reconnect to start the survey.',
    'Pas de connexion Internet. Veuillez vous reconnecter pour commencer le questionnaire.',
    'Nta murongo wa interineti uhari. Ongera ufungure interineti kugira ngo utangire.'
  ],
  offlineSubmitTitle: [
    'No internet connection',
    'Pas de connexion Internet',
    'Nta murongo wa interineti uhari'
  ],
  offlineSubmitHint: [
    'Your answers are safely saved on this device. Reconnect to the internet, then tap Try saving again.',
    'Vos réponses sont enregistrées en toute sécurité sur cet appareil. Reconnectez-vous à Internet, puis réessayez.',
    'Ibisubizo byawe bibitswe neza kuri iki gikoresho. Ongera ufungure interineti, ubone kugerageza kubika.'
  ],
  changeLangLabel: [
    'Change language',
    'Changer de langue',
    'Hindura ururimi'
  ],
  scrollToNext: [
    'Scroll down for Next',
    'Faites défiler pour Suivant',
    'Manuka hasi ukande Komeza'
  ],
  scrollToSubmit: [
    'Scroll down to Submit',
    'Faites défiler pour Envoyer',
    'Manuka hasi ukande Ohereza'
  ],
  scrollToStart: [
    'Scroll down to Start',
    'Faites défiler pour Commencer',
    'Manuka hasi utangire'
  ],
  scrollForMore: [
    'Scroll for more options',
    'Faites défiler pour plus d’options',
    'Manuka hasi urebe ibindi'
  ],
  serverWaking: [
    'Connecting to hospital server… This may take up to 30 seconds.',
    'Connexion au serveur de l’hôpital… Cela peut prendre jusqu’à 30 secondes.',
    'Turimo guhuza na seriveri y’ibitaro… Bishobora gufata amasegonda agera kuri 30.'
  ],
  connectingBtn: [
    'Connecting…',
    'Connexion…',
    'Turimo guhuza…'
  ],
  dept: ['Visited services', 'Services visités', 'Serivisi Yasuwe'],
  all: [
    'Please select all that apply',
    'Cochez toutes les réponses applicables',
    'Hitamo ibihuye byose'
  ],
  ph: ['Type here (optional)', 'Écrivez ici (facultatif)', 'Andika hano (si ngombwa)'],
  next: ['Next', 'Suivant', 'Komeza'],
  back: ['Back', 'Retour', 'Subira inyuma'],
  send: ['Submit', 'Envoyer', 'Ohereza'],
  feedbackDeleteTitle: ['Delete this feedback?', 'Supprimer cet avis ?', 'Gusiba iki gitekerezo?'],
  feedbackDeleteDescription: [
    'This feedback record will be permanently deleted. This action cannot be undone.',
    'Cet avis sera supprimé définitivement. Cette action est irréversible.',
    'Iki gitekerezo kizasibwa burundu. Iki gikorwa ntigishobora gusubizwa inyuma.'
  ],
  feedbackDeleteCancel: ['Cancel', 'Annuler', 'Hagarika'],
  feedbackDeleteConfirm: ['Delete feedback', 'Supprimer l’avis', 'Siba igitekerezo'],
};
const COOLDOWN_MS = 24 * 60 * 60 * 1000;
let welcomeTimer = null;

const RATE = P('Excellent~Excellente~Byiza cyane|Good~Bonne~Byiza|Fair~Moyenne~Mu rugero|Poor~Mauvaise~Bibi|Very poor~Très mauvaise~Bibi cyane');
const AREA = P("Reception desk~Réception~Aho bakirira abagana ivuriro|Cashier’s desk~Caisse~Aho abagana ivuriro bishyurira|Triage~Triage~Isuzuniro ry’ibanze|Consultation~Consultation~Kubonana n'umuganga|Emergency~Urgences~Aho bakirira indembe n’inkomere|Laboratory~Laboratoire~Aho batangira ibizamini|Radiology/imaging~Radiologie/Imagerie~Guca mucyuma|Minor surgery~Petite chirurgie~Kubagwa byoroheje|Physiotherapy service~Service de physiothérapie~Aho bagorora ingingo|Vaccination~Vaccination~Aho batangira inkingo|Restaurant~Restaurant~Aho batangira amafunguro");
const Q = {
  dept: { t: 'd', q: T3('Visited services~Services visités~Serivisi Yasuwe') },
  cat: {
    t: 's',
    q: T3('Patient category~Catégorie de patient~Umurwayi'),
    o: P('New patient~Nouveau patient ou nouvelle patiente~Uje bwa mbere.|Returning patient~Patient de retour~Usanzwe y’ivuriza hano.')
  },
  time: {
    t: 's',
    q: T3('Visit time~Heure de la visite~Igihe waziye'),
    o: P('8:00 AM – 5:00 PM~8h00 – 17h00~8h00 – 17h00|5:00 PM – 9:00 PM~17h00 – 21h00~17h00 – 21h00|9:00 PM – 8:00 AM~21h00 – 8h00~21h00 – 8h00')
  },
  q1: {
    t: 's',
    q: T3("1. How was your experience at the reception and registration desk?~1. Comment évaluez-vous votre expérience à l’accueil et au guichet d’enregistrement ?~1. Wakiriwe ute n’abashinzwe kwakira abatugana (reception desk)?"),
    o: RATE
  },
  q2: {
    t: 's',
    q: T3("2. How was your experience at the cashier’s desk?~2. Comment évaluez-vous votre expérience à la caisse ?~2. Wakiriwe ute n’abashinzwe kwishyuza abatugana (cash desk)?"),
    o: RATE
  },
  q3: {
    t: 's',
    q: T3('3. How long did you wait before seeing the doctor?~3. Combien de temps avez-vous attendu avant de consulter le médecin ?~3. Wategereje b’ingana iki mbere yo kubonana n\'umuganga?'),
    o: P('Less than 15 minutes~Moins de 15 minutes~Munsi y\'iminota 15|15–30 minutes~15–30 minutes~Iminota 15–30|30–60 minutes~30–60 minutes~Iminota 30–60|1–2 hours~1–2 heures~Isaha 1–2|More than 2 hours~Plus de 2 heures~Birenze amasaha 2')
  },
  q4: {
    t: 'm',
    q: T3("4. Where did you experience a delay? Please select all that apply.~4. À quel endroit avez-vous rencontré un retard ? Cochez toutes les réponses applicables.~4. Ni hehe wagize ubukererwe? Hitamo ibihuye byose."),
    o: AREA.concat(P("I did not experience any delay~Je n'ai rencontré aucun retard~Sinigeze ngira ubukererwe"))
  },
  q5: {
    t: 's',
    q: T3('5. Did the doctor listen carefully and address your concerns during the consultation?~5. Le prestataire de soins vous a-t-il écouté attentivement et a-t-il pris en compte vos préoccupations pendant la consultation ?~5. Umuganga wakwakiriye yaguteze amatwi bikunyuze mu gihe mwaganiraga ku burwayi bwawe?'),
    o: P('Yes~Oui~Yego|Partly~Partiellement~Mu rugero|No~Non~Oya')
  },
  q6: {
    t: 'm',
    q: T3('6. In which of the following OPD areas did you have an unpleasant experience?~6. Dans les services suivants, où avez-vous vécu une expérience désagréable ?~6. Ni hehe mwahuye n’ikibazo cyangwa serivisi idashimishije muri izi serivisi z’abivuza bataha ?'),
    o: AREA.concat(P('None~Aucun problème~Nta kibazo'))
  },
  q7: {
    t: 's',
    q: T3('7. How do you rate the cleanliness of the OPD area?~7. Comment évaluez-vous la propreté des locaux du service des consultations externes ?~7. Mwabonye mute isuku y’aho abivuza bakirirwa?'),
    o: RATE
  },
  q8: {
    t: 's',
    q: T3('8. Overall, how satisfied are you with your visit today?~8. Dans l\'ensemble, êtes-vous satisfait(e) de votre visite d’aujourd’hui ?~8. Muri rusange, wanyuzwe ute n\'uburyo wakiriwe mu bitaro bya Dream Medical center (DMC)?'),
    o: P('Very satisfied~Très satisfait(e)~Ndanyuzwe cyane|Satisfied~Satisfait(e)~Ndanyuzwe|Neutral~Neutre~Mu rugero|Dissatisfied~Insatisfait(e)~Sinanyuzwe|Very dissatisfied~Très insatisfait(e)~Sinanyuzwe na gato')
  },
  q9: {
    t: 'x',
    q: T3("9. What additional services would you like Dream Medical Center to offer?~9. Quels services supplémentaires souhaiteriez-vous que Dream Medical Center propose ?~9. Ni izihe serivisi z'inyongera wifuza ko ibitaro bya Dream Medical Center (DMC) byatanga?")
  },
  q10: {
    t: 'x',
    q: T3('10. Please tell us how we can improve. Add any other comments or suggestions.~10. Merci de nous indiquer comment nous améliorer. Vous pouvez également ajouter tout autre commentaire ou suggestion.~10. Turabasaba ibitekerezo by’ibyo twanoza, n’Ikindi cyose mwifuza kutubwira muhawe ikaze.')
  }
};

const OPD = P("Gynecology & Obstetrics~Gynécologie-obstétrique~Ubuvuzi bw’ababyeyi|Internal medicine~Médecine interne~Ubuvuzi bw’imbere mu Mubiri|Orthopedics~Orthopédie~Ubuvuzi bw’indwara z’amagufa|Pediatrics~Pédiatrie~Ubuvuzi bw'Abana|General surgery~Chirurgie générale~Imbagwa|Physiotherapy & rehabilitation~Physiothérapie et rééducation~kugorora ingingo|General medicine~Médecine générale~Ubuvuzi Rusange|ENT~ORL~Ubuvuzi bw’indwara z’amatwi, Izuru n'Umuhogo|Urology~Urologie~Ubuvuzi bw’umuyoboro w'Inkari|Ophthalmology~Ophtalmologie~Ubuvuzi bw’amaso|Dental~Dentaire~Ubuvuzi bw’amenyo|Emergency & observation~Urgences et observation~Aho bakirira indembe n’inkomere|Radiology / Imaging~Radiologie / imagerie~Guca mu cyuma|Vaccination~Vaccination~Aho batangira Inkingo|Laboratory~Laboratoire~Aho batangira ibizamini|Minor surgery~Petite chirurgie~Kubagwa Byoroheje");

let cfg = ld('dmc_c', null);
if (!cfg || !cfg.v || cfg.v < 2) {
  cfg = {
    v: 2,
    depts: OPD.map((n, k) => ({ id: 'o' + k, n }))
  };
  sv('dmc_c', cfg);
}

async function loadDepartments(includeInactive = false, requestOptions = {}) {
  const departments = await apiRequest(`/api/departments${includeInactive ? '?all=1' : ''}`, 'GET', undefined, requestOptions);
  cfg.depts = departments.map((department) => ({
    id: department.id,
    n: department.labels,
    active: department.is_active
  }));
  if (!includeInactive) sv('dmc_c', cfg);
  departmentsLoaded = true;
}

function toFeedbackResponse(row) {
  const submittedAt = Date.parse(row.submitted_at);
  if (!Number.isFinite(submittedAt)) {
    throw new Error(`Feedback record ${row.id || '(unknown)'} has an invalid submission time.`);
  }
  return {
    id: row.id,
    t: submittedAt,
    l: row.language,
    d: row.department_id,
    dn: row.department_name,
    a: row.answers,
    sentiment: row.sentiment || null,
    urgent: Boolean(row.urgent),
    reason: row.urgent_reason || '',
    signals: Array.isArray(row.urgent_signals) ? row.urgent_signals : [],
    analysisSource: row.analysis_source || '',
    detectedLang: row.detected_language || row.language || 'en',
    patientPhone: row.patient_phone_e164 || '',
    patientFollowUpOptIn: Boolean(row.patient_followup_opt_in || row.patient_phone_e164),
    followUpStatus: row.followup_status || 'none',
    assignedToUserId: row.assigned_to_user_id || '',
    assignedToName: row.assigned_to_name || '',
    aiBrief: row.ai_brief || '',
    committeeNotes: row.committee_notes || '',
    discussedAt: row.discussed_at || null,
    discussedBy: row.discussed_by || '',
    aiResponseAnalysis: row.ai_response_analysis || null,
    followUpSmsDraft: row.followup_sms_draft || '',
    followUpSmsText: row.followup_sms_text || '',
    followUpSentAt: row.followup_sent_at || null,
    followUpSentBy: row.followup_sent_by || '',
    followUpMessageId: row.followup_message_id || ''
  };
}

async function loadAdminData() {
  adminLoading = true;
  adminError = '';
  admin();
  try {
    const [responses, departments, alerts, assigneesRes] = await Promise.all([
      apiRequest('/api/responses'),
      apiRequest('/api/departments?all=1'),
      apiRequest('/api/admin/alerts').catch(() => []),
      apiRequest('/api/dashboard/assignees').catch(() => ({ assignees: [] }))
    ]);
    feedbackResponses = responses.map(toFeedbackResponse);
    feedbackAlerts = Array.isArray(alerts) ? alerts : [];
    dashboardAssignees = Array.isArray(assigneesRes?.assignees) ? assigneesRes.assignees : [];
    cfg.depts = departments.map((department) => ({
      id: department.id,
      n: department.labels,
      active: department.is_active
    }));
    departmentsLoaded = true;
    adminDataLoaded = true;
    startDashboardFeedbackRefresh();
  } catch (error) {
    console.error('Could not load dashboard data:', error);
    adminError = 'Dashboard data could not be loaded. Check database setup and account permissions.';
  } finally {
    adminLoading = false;
    admin();
  }
}

async function refreshDashboardFeedback() {
  if (!adminSession || location.hash !== '#admin' || !adminDataLoaded || adminLoading || dashboardFeedbackRefreshInProgress || isAppOffline()) return;
  dashboardFeedbackRefreshInProgress = true;
  try {
    const [responses, alerts] = await Promise.all([
      apiRequest('/api/responses', 'GET', undefined, { background: true }),
      apiRequest('/api/admin/alerts', 'GET', undefined, { background: true }).catch(() => [])
    ]);
    if (Array.isArray(alerts)) feedbackAlerts = alerts;
    const updatedResponses = responses.map(toFeedbackResponse);
    const sig = (list) => list.map((r) => [r.id, r.t, r.followUpStatus, r.patientPhone, r.assignedToName, r.discussedAt, r.followUpSentAt]);
    if (JSON.stringify(sig(feedbackResponses)) !== JSON.stringify(sig(updatedResponses))) {
      feedbackResponses = updatedResponses;
      admin();
    }
  } catch (error) {
    console.error('Could not refresh dashboard feedback:', error);
    if (error.status === 401) {
      stopDashboardFeedbackRefresh();
      adminSession = null;
      const isExpired = error.code === 'session_expired_inactivity' || error.details?.error === 'session_expired_inactivity';
      const reasonParam = isExpired ? 'reason=inactivity&' : '';
      location.assign(`login.html?${reasonParam}next=${encodeURIComponent('index.html#admin')}`);
    }
  } finally {
    dashboardFeedbackRefreshInProgress = false;
  }
  if (tab === 'audit') await loadAuditEvents(false, true);
}

function startDashboardFeedbackRefresh() {
  if (dashboardFeedbackTimer !== null || location.hash !== '#admin') return;
  dashboardFeedbackTimer = setInterval(refreshDashboardFeedback, 3000);
}

function stopDashboardFeedbackRefresh() {
  if (dashboardFeedbackTimer === null) return;
  clearInterval(dashboardFeedbackTimer);
  dashboardFeedbackTimer = null;
}

async function initializeAdmin() {
  try {
    adminSession = await apiRequest('/api/dashboard/session');
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('dmc_has_active_session', '1');
      localStorage.setItem('dmc_session_last_active', String(Date.now()));
    }
    await loadAdminData();
  } catch (error) {
    console.error('Could not initialize the admin dashboard:', error);
    adminLoading = false;
    if (error.status === 401) {
      const isExpired = error.code === 'session_expired_inactivity' || error.details?.error === 'session_expired_inactivity';
      const reasonParam = isExpired ? 'reason=inactivity&' : '';
      location.assign(`login.html?${reasonParam}next=${encodeURIComponent('index.html#admin')}`);
      return;
    }
    adminError = error.status === 403
      ? 'This account must be approved before it can access the dashboard.'
      : 'Dashboard access could not be verified. Check server setup and account permissions.';
    admin();
  }
}

const flow = () => ['time', 'dept', 'cat', 'q1', 'q2', 'q3', 'q4', 'q5', 'q6', 'q7', 'q8', 'q9', 'q10'];
let currentSurveyView = 'splash'; // 'splash' | 'intro' | 'survey' | 'submitting' | 'complete' | 'admin'
let langMenuOpen = false;

function renderHeaderLangPicker() {
  const globeSvg = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>';
  const chevSvg = '<svg class="lang-trigger-chev" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>';
  const checkSvg = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>';
  const currentCode = (S.lang || 'en').toUpperCase();
  const items = LG.map(([code, label]) => {
    const active = S.lang === code;
    return `<button type="button" class="lang-menu-item${active ? ' on' : ''}" role="menuitemradio" aria-checked="${active}" data-lang="${code}" onclick="changeLanguage('${code}')"><span>${esc(label)}</span><span class="lang-menu-code">${active ? checkSvg : esc(code.toUpperCase())}</span></button>`;
  }).join('');
  return `<div class="lang-picker${langMenuOpen ? ' open' : ''}" id="lang-picker"><button type="button" class="lang-trigger" id="lang-trigger" aria-haspopup="menu" aria-expanded="${langMenuOpen}" aria-label="${esc(g(U.changeLangLabel))}" onclick="toggleLangMenu(event)">${globeSvg}<span>${esc(currentCode)}</span>${chevSvg}</button><div class="lang-menu" id="lang-menu" role="menu" aria-label="${esc(g(U.changeLangLabel))}"${langMenuOpen ? '' : ' hidden'}>${items}</div></div>`;
}

function renderIntroLangBar() {
  const globeSvg = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>';
  const pills = LG.map(([code, label]) => {
    const active = S.lang === code;
    return `<button type="button" class="intro-lang-pill${active ? ' on' : ''}" data-lang="${code}" aria-pressed="${active}" onclick="changeLanguage('${code}')">${esc(label)}</button>`;
  }).join('');
  return `<div class="intro-lang-wrap"><span class="intro-lang-icon" aria-hidden="true">${globeSvg}</span><div class="intro-lang-bar" role="group" aria-label="${esc(g(U.changeLangLabel))}">${pills}</div></div>`;
}

function closeLangMenu() {
  if (!langMenuOpen) return;
  langMenuOpen = false;
  const picker = $('lang-picker');
  const trigger = $('lang-trigger');
  const menu = $('lang-menu');
  if (picker) picker.classList.remove('open');
  if (trigger) trigger.setAttribute('aria-expanded', 'false');
  if (menu) {
    menu.setAttribute('hidden', '');
    menu.hidden = true;
  }
}

function toggleLangMenu(event) {
  if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
  langMenuOpen = !langMenuOpen;
  const picker = $('lang-picker');
  const trigger = $('lang-trigger');
  const menu = $('lang-menu');
  if (picker) picker.classList.toggle('open', langMenuOpen);
  if (trigger) trigger.setAttribute('aria-expanded', String(langMenuOpen));
  if (menu) {
    menu.hidden = !langMenuOpen;
    if (langMenuOpen) {
      if (typeof menu.removeAttribute === 'function') menu.removeAttribute('hidden');
    } else {
      menu.setAttribute('hidden', '');
    }
  }
}

function changeLanguage(code) {
  if (!IX.hasOwnProperty(code)) return;
  langMenuOpen = false;
  if (answerTimer !== null) {
    clearTimeout(answerTimer);
    answerTimer = null;
  }
  S.lang = code;
  if (document && document.documentElement) {
    document.documentElement.lang = code;
  }
  if (networkState !== 'online') renderNetworkBanner();
  if (currentSurveyView === 'survey') {
    saveSurveyProgress();
    render(false);
  } else if (currentSurveyView === 'intro') {
    renderIntro(false);
  }
}

function render(animate = true) {
  currentSurveyView = 'survey';
  langMenuOpen = false;
  const f = flow(), st = f[i], t = (k) => g(U[k]);
  let title = '', hint = '', b = '';
  if (st === 'dept') {
    title = t('dept');
    b = cfg.depts.map((d) => `<button class="opt ${S.dept === d.id ? 'on' : ''}" onclick="pick('dept','${d.id}')"><b></b>${esc(g(d.n))}</button>`).join('');
  } else {
    const q = Q[st], m = q.t === 'm';
    title = g(q.q);
    if (m && !title.toLowerCase().includes(t('all').toLowerCase())) hint = t('all');
    if (q.t === 'x') {
      b += `<textarea placeholder="${t('ph')}" oninput="setTextAnswer('${st}',this.value)">${esc(S.a[st] || '')}</textarea>`;
    } else {
      b += q.o.map((o, k) => {
        const on = m ? (S.a[st] || []).includes(k) : S.a[st] === k;
        return `<button class="opt ${m ? 'm' : ''} ${on ? 'on' : ''}" data-question="${st}" data-option="${k}" aria-pressed="${on}" onclick="${m ? `tog('${st}',${k})` : `ans('${st}',${k})`}"><b></b>${g(o)}</button>`;
      }).join('');
    }
    if (q.t !== 's') {
      b += `<button class="btn ${m && !(S.a[st] || []).length ? 'disabled' : ''}" onclick="nxt()">${i === f.length - 1 ? t('send') : t('next')}</button>`;
    }
  }

  $('app').innerHTML = `<div class="wrap screen${animate ? ' screen-enter' : ''}"><div class="top"><div class="top-row"><img src="logo.svg" alt="DMC" width="760" height="221" decoding="async"><div class="top-actions">${renderHeaderLangPicker()}${i > 0 ? `<button class="ghost" onclick="go(-1)"><i class='bx bx-chevron-left'></i> ${t('back')}</button>` : ''}</div></div><div class="bar"><i style="width:${(i / f.length) * 100}%"></i></div><div class="top-title"><h2>${title}</h2>${hint ? `<p class="hint">${hint}</p>` : ''}</div></div>${b}</div>`;
  scheduleScrollPrompt('survey');
}

const up_ = () => {
  i += 1;
  saveSurveyProgress();
  render();
  scrollTo(0, 0);
};

function renderIntro(animate = true) {
  currentSurveyView = 'intro';
  langMenuOpen = false;
  $('app').innerHTML = `<main class="intro-card${animate ? ' screen-enter' : ''}">${renderIntroLangBar()}<img class="intro-logo" src="logo.svg" alt="Dream Medical Center Hospital" width="760" height="221" loading="lazy" decoding="async"><p class="eyebrow">${esc(g(U.welcome))}</p><h1 id="intro-title">${esc(g(U.introTitle))}</h1><p class="intro-copy" id="intro-body">${esc(g(U.introBody))}</p><div class="intro-notice" id="intro-notice" role="note"><i class='bx bx-error-circle intro-notice-icon' aria-hidden="true"></i><span class="intro-notice-text"><strong>${esc(g(U.introNoticePrefix))}</strong> ${esc(g(U.introNoticeBody))}</span></div><p class="error" id="intro-error" role="alert"></p><button class="btn intro-start" id="start-survey" onclick="startSurvey()">${esc(g(U.startSurvey))} <i class='bx bx-right-arrow-alt'></i></button></main>`;
  scheduleScrollPrompt('intro');
}

const PROGRESS_KEY = 'dmc_survey_progress';
let completedReviewEligible = false;
let completedFollowUp = null;

function sanitizeSurveyAnswers(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const clean = {};
  for (const [key, spec] of Object.entries(Q)) {
    if (key === 'dept' || !Object.prototype.hasOwnProperty.call(raw, key)) continue;
    const val = raw[key];
    if (spec.t === 's') {
      if (typeof val === 'number' && Number.isInteger(val) && val >= 0 && val < spec.o.length) {
        clean[key] = val;
      }
    } else if (spec.t === 'm') {
      if (Array.isArray(val)) {
        const valid = [...new Set(val.filter((n) => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n < spec.o.length))];
        if (valid.length > 0) clean[key] = valid;
      }
    } else if (spec.t === 'x') {
      if (typeof val === 'string') {
        clean[key] = val;
      }
    }
  }
  return clean;
}

function saveSurveyProgress() {
  try {
    const steps = flow();
    const clampedIndex = Math.max(0, Math.min(steps.length - 1, Number.isInteger(i) ? i : 0));
    const payload = {
      v: 1,
      stage: 'survey',
      lang: IX.hasOwnProperty(S.lang) ? S.lang : 'en',
      dept: typeof S.dept === 'string' && S.dept ? S.dept : null,
      a: sanitizeSurveyAnswers(S.a),
      i: clampedIndex,
      savedAt: Date.now()
    };
    localStorage.setItem(PROGRESS_KEY, JSON.stringify(payload));
  } catch (error) {
    // Non-fatal: private browsing or storage limits must never interrupt the survey.
  }
}

function clearSurveyProgress() {
  try {
    localStorage.removeItem(PROGRESS_KEY);
  } catch (error) { }
}

function loadSurveyProgress() {
  try {
    const raw = localStorage.getItem(PROGRESS_KEY);
    if (!raw) return false;
    const saved = JSON.parse(raw);
    if (!saved || typeof saved !== 'object' || saved.stage !== 'survey') {
      clearSurveyProgress();
      return false;
    }
    if (!Number.isFinite(saved.savedAt) || Date.now() - saved.savedAt >= COOLDOWN_MS) {
      clearSurveyProgress();
      return false;
    }
    const steps = flow();
    const restoredIndex = Number.isInteger(saved.i)
      ? Math.max(0, Math.min(steps.length - 1, saved.i))
      : 0;
    const restoredLang = IX.hasOwnProperty(saved.lang) ? saved.lang : 'en';
    const restoredAnswers = sanitizeSurveyAnswers(saved.a);
    const nextState = { lang: restoredLang, a: restoredAnswers };
    if (typeof saved.dept === 'string' && saved.dept) {
      nextState.dept = saved.dept;
    }
    S = nextState;
    i = restoredIndex;
    if (document && document.documentElement) document.documentElement.lang = restoredLang;
    return true;
  } catch (error) {
    console.error('Could not restore saved survey progress:', error);
    clearSurveyProgress();
    return false;
  }
}

function setTextAnswer(st, value) {
  S.a[st] = value;
  saveSurveyProgress();
  scheduleScrollPrompt('survey', SCROLL_PROMPT_IDLE_MS);
}

function normalizeFollowUpState(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (typeof raw.feedbackId !== 'string' || !raw.feedbackId || typeof raw.followUpToken !== 'string' || !raw.followUpToken) {
    return null;
  }
  return {
    feedbackId: raw.feedbackId,
    followUpToken: raw.followUpToken,
    saved: Boolean(raw.saved),
    maskedPhone: typeof raw.maskedPhone === 'string' ? raw.maskedPhone : ''
  };
}

function storeCompletion(submittedAt = Date.now(), reviewEligible = false, followUpInfo = null) {
  completedReviewEligible = Boolean(reviewEligible);
  completedFollowUp = completedReviewEligible ? null : normalizeFollowUpState(followUpInfo);
  const payload = { submittedAt, lang: S.lang };
  if (completedReviewEligible) payload.reviewEligible = true;
  if (completedFollowUp) payload.followUp = completedFollowUp;
  const completion = JSON.stringify(payload);
  localStorage.setItem('dmc_completed', completion);
  if (localStorage.getItem('dmc_completed') !== completion) {
    throw new Error('Browser storage did not retain the survey completion status.');
  }
  clearSurveyProgress();
}

function clearStoredReviewInvite() {
  completedReviewEligible = false;
  try {
    const completed = JSON.parse(localStorage.getItem('dmc_completed') || 'null');
    if (completed && completed.reviewEligible) {
      delete completed.reviewEligible;
      localStorage.setItem('dmc_completed', JSON.stringify(completed));
    }
  } catch (error) { }
}

function updateStoredFollowUp(followUpInfo) {
  completedFollowUp = normalizeFollowUpState(followUpInfo);
  try {
    const completed = JSON.parse(localStorage.getItem('dmc_completed') || 'null');
    if (completed && typeof completed === 'object') {
      if (completedFollowUp) completed.followUp = completedFollowUp;
      else delete completed.followUp;
      localStorage.setItem('dmc_completed', JSON.stringify(completed));
    }
  } catch (error) { }
}

function clearStoredFollowUp() {
  updateStoredFollowUp(null);
}

function loadCompletion() {
  try {
    const completed = JSON.parse(localStorage.getItem('dmc_completed') || 'null');
    if (!Number.isFinite(completed?.submittedAt)) return false;
    if (Date.now() - completed.submittedAt >= COOLDOWN_MS) {
      localStorage.removeItem('dmc_completed');
      completedReviewEligible = false;
      completedFollowUp = null;
      return false;
    }
    if (IX.hasOwnProperty(completed.lang)) S.lang = completed.lang;
    completedReviewEligible = Boolean(completed.reviewEligible);
    completedFollowUp = completedReviewEligible ? null : normalizeFollowUpState(completed.followUp);
    clearSurveyProgress();
    return true;
  } catch (error) {
    console.error('Could not restore the saved survey status:', error);
    return false;
  }
}

function getDeviceId() {
  const key = 'dmc_device_id';
  let deviceId = localStorage.getItem(key);
  if (!deviceId) {
    deviceId = crypto.randomUUID();
    localStorage.setItem(key, deviceId);
  }
  return deviceId;
}

function renderComplete(showReview = false, followUpInfo = completedFollowUp) {
  currentSurveyView = 'complete';
  langMenuOpen = false;
  teardownScrollPrompt();
  clearInterval(progressTimer);
  progressTimer = null;
  const activeFollowUp = !showReview ? normalizeFollowUpState(followUpInfo) : null;
  const postSubmitCard = showReview
    ? renderReviewInvite()
    : activeFollowUp
      ? renderFollowUpOptIn(activeFollowUp)
      : '';
  $('app').innerHTML = `<main class="completion-card screen-enter" role="status" aria-live="polite"><div class="completion-orbit" aria-hidden="true"><i class='bx bx-check completion-check'></i></div><h1>${esc(g(U.completionTitle))}</h1><p class="intro-copy completion-body">${esc(g(U.completionBody))}</p><div class="completion-stamp"><i class='bx bx-check'></i> ${esc(g(U.completedBadge))}</div>${postSubmitCard}</main>`;
}

/* Google review invitation: shown ONLY right after a submission that clearly expressed satisfaction. */
const GOOGLE_REVIEW_URL = 'https://g.page/r/CX7eoOk8iyuSEBM/review?utm_source=gbp&utm_medium=reviews&utm_campaign=qr';
const AREA_NONE_INDEX = 11; // "None" is the last q6 option, after the 11 OPD areas

/* Mirrors isSatisfiedSurvey() in backend/alertRules.js */
function isSatisfiedSurvey(answers) {
  if (!answers || typeof answers !== 'object') return false;
  const num = (v) => (v === null || v === undefined || v === '' ? NaN : Number(v));
  const overall = num(answers.q8);
  if (overall !== 0 && overall !== 1) return false;
  if (num(answers.q5) === 2) return false;
  if (['q1', 'q2', 'q7'].some((key) => num(answers[key]) === 3 || num(answers[key]) === 4)) return false;
  if (Array.isArray(answers.q6) && answers.q6.some((v) => num(v) !== AREA_NONE_INDEX)) return false;
  return true;
}

function renderReviewInvite() {
  const stars = '<i class="bx bxs-star"></i>'.repeat(5);
  const googleG = '<svg class="review-g" viewBox="0 0 48 48" aria-hidden="true" focusable="false"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>';
  return `<section class="review-invite" id="review-invite" aria-labelledby="review-invite-title">
    <div class="review-stars" aria-hidden="true">${stars}</div>
    <p class="review-eyebrow">${esc(g(U.reviewEyebrow))}</p>
    <h2 id="review-invite-title">${esc(g(U.reviewTitle))}</h2>
    <p class="review-body">${esc(g(U.reviewBody))}</p>
    <a class="review-cta" href="${esc(GOOGLE_REVIEW_URL)}" target="_blank" rel="noopener noreferrer" onclick="reviewOpened()">
      <span class="review-cta-icon">${googleG}</span>
      <span class="review-cta-text"><b>${esc(g(U.reviewButton))}</b><small>${esc(g(U.reviewButtonHint))}</small></span>
      <i class='bx bx-right-arrow-alt review-cta-arrow' aria-hidden="true"></i>
    </a>
    <button type="button" class="review-later" onclick="dismissReviewInvite()">${esc(g(U.reviewLater))}</button>
  </section>`;
}

function reviewOpened() {
  clearStoredReviewInvite();
  setTimeout(() => {
    const invite = $('review-invite');
    if (invite) invite.innerHTML = `<p class="review-thanks"><i class='bx bxs-heart' aria-hidden="true"></i> ${esc(g(U.reviewThanks))}</p>`;
  }, 400);
}

function dismissReviewInvite() {
  clearStoredReviewInvite();
  const invite = $('review-invite');
  if (invite) invite.remove();
}

function handleNumericPhoneKeyDown(event) {
  if (!event || event.ctrlKey || event.metaKey || event.altKey) return true;
  const allowedKeys = new Set([
    'Backspace', 'Delete', 'Tab', 'Escape', 'Enter',
    'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown',
    'Home', 'End'
  ]);
  if (allowedKeys.has(event.key)) return true;
  if (typeof event.key === 'string' && event.key.length === 1 && !/^\d$/.test(event.key)) {
    if (typeof event.preventDefault === 'function') event.preventDefault();
    return false;
  }
  return true;
}

function handleNumericPhoneBeforeInput(event) {
  if (!event || typeof event.data !== 'string') return true;
  if (!/\d/.test(event.data) && typeof event.preventDefault === 'function') {
    event.preventDefault();
    return false;
  }
  return true;
}

function sanitizeNumericPhoneInput(input) {
  if (!input || typeof input.value !== 'string') return '';
  const digits = input.value.replace(/\D+/g, '');
  if (input.value !== digits) {
    const selStart = typeof input.selectionStart === 'number' ? input.selectionStart : null;
    const beforeCursor = selStart !== null ? input.value.slice(0, selStart).replace(/\D+/g, '').length : null;
    input.value = digits;
    if (beforeCursor !== null && typeof input.setSelectionRange === 'function') {
      try { input.setSelectionRange(beforeCursor, beforeCursor); } catch (_) { }
    }
  }
  return digits;
}

function validatePatientPhoneInput(raw) {
  const cleaned = String(raw || '').replace(/\D+/g, '');
  if (!cleaned) return false;
  if (/^07[2389]\d{7}$/.test(cleaned)) return true;
  if (/^7[2389]\d{7}$/.test(cleaned)) return true;
  if (/^2507[2389]\d{7}$/.test(cleaned)) return true;
  return false;
}

function renderFollowUpOptIn(followUpInfo) {
  if (!followUpInfo) return '';
  if (followUpInfo.saved) {
    return `<section class="followup-optin is-saved" id="followup-optin" aria-labelledby="followup-optin-title">
      <div class="followup-icon-badge is-saved" aria-hidden="true"><i class='bx bx-check-shield'></i></div>
      <h2 id="followup-optin-title">${esc(g(U.followUpSavedTitle))}</h2>
      ${followUpInfo.maskedPhone ? `<p class="followup-saved-phone"><i class='bx bx-message-rounded-check'></i> ${esc(followUpInfo.maskedPhone)}</p>` : ''}
      <p class="followup-body">${esc(g(U.followUpSavedBody))}</p>
    </section>`;
  }
  return `<section class="followup-optin" id="followup-optin" aria-labelledby="followup-optin-title">
    <div class="followup-icon-badge" aria-hidden="true"><i class='bx bx-message-rounded-dots'></i></div>
    <p class="followup-eyebrow">${esc(g(U.followUpEyebrow))}</p>
    <h2 id="followup-optin-title">${esc(g(U.followUpTitle))}</h2>
    <p class="followup-body">${esc(g(U.followUpBody))}</p>
    <form class="followup-form" id="followup-phone-form" onsubmit="submitPatientFollowUpPhone(event)" novalidate>
      <label class="followup-label" for="followup-phone-input">${esc(g(U.followUpLabel))}</label>
      <div class="followup-input-wrap">
        <i class='bx bx-phone' aria-hidden="true"></i>
        <input type="tel" id="followup-phone-input" class="followup-input" inputmode="numeric" pattern="[0-9]*" autocomplete="tel-national" maxlength="15" onkeydown="return handleNumericPhoneKeyDown(event)" onbeforeinput="return handleNumericPhoneBeforeInput(event)" oninput="sanitizeNumericPhoneInput(this)" placeholder="${esc(g(U.followUpPlaceholder))}">
      </div>
      <p class="followup-hint">${esc(g(U.followUpHint))}</p>
      <p class="followup-error" id="followup-phone-error" role="alert"></p>
      <button type="submit" class="followup-submit" id="followup-phone-submit">
        <i class='bx bx-send' aria-hidden="true"></i> ${esc(g(U.followUpSubmit))}
      </button>
    </form>
    <button type="button" class="review-later" onclick="dismissFollowUpOptIn()">${esc(g(U.followUpSkip))}</button>
  </section>`;
}

async function submitPatientFollowUpPhone(event) {
  if (event && typeof event.preventDefault === 'function') event.preventDefault();
  const active = completedFollowUp;
  if (!active || !active.feedbackId || !active.followUpToken) return;
  const input = $('followup-phone-input');
  const errorEl = $('followup-phone-error');
  const submitBtn = $('followup-phone-submit');
  const rawPhone = input ? sanitizeNumericPhoneInput(input) : '';

  if (errorEl) errorEl.textContent = '';
  if (!validatePatientPhoneInput(rawPhone)) {
    if (errorEl) errorEl.textContent = g(U.followUpInvalidPhone);
    if (input && typeof input.focus === 'function') input.focus();
    return;
  }

  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.innerHTML = `<i class='bx bx-loader-alt bx-spin' aria-hidden="true"></i> ${esc(g(U.followUpSaving))}`;
  }
  try {
    const res = await apiRequest('/api/feedback/follow-up-phone', 'POST', {
      feedbackId: active.feedbackId,
      deviceId: getDeviceId(),
      followUpToken: active.followUpToken,
      phone: rawPhone
    });
    const updated = {
      ...active,
      saved: true,
      maskedPhone: res?.maskedPhone || ''
    };
    updateStoredFollowUp(updated);
    uiCraft()?.pulseConfirm(submitBtn, { tone: 'success', haptic: true });
    renderComplete(false, updated);
    uiCraft()?.highlightUpdated('#followup-optin');
  } catch (err) {
    if (errorEl) {
      errorEl.textContent = err?.code === 'invalid_phone' || err?.details?.error === 'invalid_phone'
        ? g(U.followUpInvalidPhone)
        : g(U.followUpSaveError);
    }
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.innerHTML = `<i class='bx bx-send' aria-hidden="true"></i> ${esc(g(U.followUpSubmit))}`;
    }
  }
}

function dismissFollowUpOptIn() {
  clearStoredFollowUp();
  const card = $('followup-optin');
  if (card) card.remove();
}

function hideSplash(callback) {
  const splash = $('splash');
  if (!splash) {
    callback();
    return;
  }
  const vid = splash.querySelector?.('video');
  if (vid && typeof vid.pause === 'function') vid.pause();
  callback();
  splash.classList.add('off');
  setTimeout(() => {
    splash.remove();
  }, 300);
}

function renderSubmitting(progress, message) {
  currentSurveyView = 'submitting';
  langMenuOpen = false;
  teardownScrollPrompt();
  const value = Math.min(100, Math.max(0, Math.round(progress)));
  const bar = $('submit-progress');
  const label = $('submit-step');
  const percent = $('submit-percent');
  if (!bar) {
    $('app').innerHTML = `<main class="submit-card screen-enter" role="status" aria-live="polite"><div class="submit-orbit" aria-hidden="true"><span class="submit-orbit-dot"></span></div><p class="eyebrow">${esc(g(U.surveyProgress))}</p><h1>${esc(g(U.submittingTitle))}</h1><p class="intro-copy" id="submit-step">${esc(message)}</p><div class="submit-progress-track" role="progressbar" aria-label="${esc(g(U.submittingTitle))}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${value}"><span id="submit-progress" style="width:${value}%"></span></div><p class="submit-percent" id="submit-percent">${value}%</p><div class="submit-status"><span></span>${esc(g(U.submitting))}</div></main>`;
    return;
  }
  bar.style.width = `${value}%`;
  bar.parentElement.setAttribute('aria-valuenow', String(value));
  label.textContent = message;
  percent.textContent = `${value}%`;
}

async function startSurvey() {
  const button = $('start-survey');
  const notice = $('intro-error');
  if (button) button.disabled = true;
  if (notice) {
    notice.textContent = '';
    if (notice.classList) notice.classList.remove('is-waking');
  }
  const onWaking = () => {
    if (notice) {
      notice.textContent = g(U.serverWaking);
      if (notice.classList) notice.classList.add('is-waking');
    }
    if (button) {
      button.innerHTML = `${esc(g(U.connectingBtn))}`;
    }
  };
  try {
    if (loadCompletion()) {
      renderComplete(completedReviewEligible, completedFollowUp);
      return;
    }
    if (isAppOffline()) {
      handleNetworkOffline();
      throw new Error('offline');
    }
    if (!departmentsLoaded) await loadDepartments(false, { coldStartRetry: true, onWaking });
    const storageCheck = 'dmc_storage_check';
    localStorage.setItem(storageCheck, 'available');
    if (localStorage.getItem(storageCheck) !== 'available') {
      throw new Error('Browser storage did not retain a test value.');
    }
    localStorage.removeItem(storageCheck);
    try {
      await apiRequest('/api/check', 'POST', { deviceId: getDeviceId() }, { coldStartRetry: true, onWaking });
    } catch (error) {
      if (error.status !== 409 || error.details?.error !== 'duplicate_submission') throw error;
      const retryAfterMs = Number(error.details.retryAfterSeconds) * 1000;
      storeCompletion(Date.now() - (COOLDOWN_MS - retryAfterMs));
      renderComplete();
      return;
    }
    i = 0;
    saveSurveyProgress();
    render();
    scrollTo(0, 0);
  } catch (error) {
    console.error('Could not start the survey:', error);
    if (notice) {
      if (notice.classList) notice.classList.remove('is-waking');
      notice.textContent = String(error?.message || error).includes('Browser storage')
        ? g(U.deviceStorageError)
        : isAppOffline()
          ? g(U.offlineStartError)
          : g(U.connectionError);
    }
    if (button) {
      button.disabled = false;
      button.innerHTML = `${esc(g(U.startSurvey))}<span aria-hidden="true"> →</span>`;
    }
  }
}

function pick(k, v) {
  S[k] = v;
  up_();
}

function go(d) {
  if (answerTimer !== null) {
    clearTimeout(answerTimer);
    answerTimer = null;
  }
  i = Math.max(0, i + d);
  saveSurveyProgress();
  render();
  scrollTo(0, 0);
}

function ans(s, k) {
  if (answerTimer !== null) return;
  S.a[s] = k;
  saveSurveyProgress();
  let chosenOption = null;
  document.querySelectorAll(`.opt[data-question="${s}"]`).forEach((option) => {
    const selected = Number(option.dataset.option) === k;
    option.classList.toggle('on', selected);
    option.setAttribute('aria-pressed', String(selected));
    if (selected) chosenOption = option;
  });
  if (chosenOption) {
    uiCraft()?.pulseConfirm(chosenOption, { tone: 'brand', haptic: true });
  }
  answerTimer = setTimeout(() => {
    answerTimer = null;
    nxt();
  }, 180);
}

function tog(s, k) {
  const ex = Q[s].o.length - 1;
  let a = S.a[s] || [];
  a = a.includes(k) ? a.filter((x) => x !== k) : k === ex ? [k] : a.filter((x) => x !== ex).concat(k);
  S.a[s] = a;
  saveSurveyProgress();
  document.querySelectorAll(`.opt[data-question="${s}"]`).forEach((option) => {
    const selected = a.includes(Number(option.dataset.option));
    option.classList.toggle('on', selected);
    option.setAttribute('aria-pressed', String(selected));
  });
  const next = document.querySelector('.btn');
  if (next) {
    next.disabled = a.length === 0;
    if (next.classList) next.classList.toggle('disabled', a.length === 0);
  }
  scheduleScrollPrompt('survey', a.length > 0 ? SCROLL_PROMPT_SELECT_MS : SCROLL_PROMPT_IDLE_MS);
}

function nxt() {
  if (i === flow().length - 1) return submit();
  up_();
}

async function submit() {
  if (submitting) return;
  if (isAppOffline()) {
    currentSurveyView = 'submitting';
    teardownScrollPrompt();
    handleNetworkOffline();
    saveSurveyProgress();
    $('app').innerHTML = `<main class="submit-card screen-enter" role="alert" aria-live="assertive"><div class="submit-error-mark" aria-hidden="true"><svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><line x1="2" y1="2" x2="22" y2="22"/><path d="M8.5 16.5a5 5 0 0 1 7 0"/><path d="M2 8.82a15 15 0 0 1 4.17-2.65"/><path d="M10.66 5c4.01-.36 8.14.9 11.34 3.76"/><path d="M16.85 11.25a10 10 0 0 1 2.22 1.68"/><path d="M5 13a10 10 0 0 1 5.24-2.76"/><line x1="12" y1="20" x2="12.01" y2="20"/></svg></div><h1>${esc(g(U.offlineSubmitTitle))}</h1><p class="intro-copy">${esc(g(U.offlineSubmitHint))}</p><button class="btn intro-start" onclick="submit()"><i class='bx bx-refresh'></i> ${esc(g(U.retrySubmit))}</button></main>`;
    return;
  }
  submitting = true;
  const startedAt = Date.now();
  let progress = 7;
  renderSubmitting(progress, g(U.submittingStep));
  let wakingMessageActive = false;
  progressTimer = setInterval(() => {
    progress = Math.min(92, progress + Math.max(1, (92 - progress) * 0.045));
    const step = wakingMessageActive
      ? g(U.serverWaking)
      : progress < 38 ? g(U.submittingStep) : progress < 72 ? g(U.savingAnswers) : g(U.submittingTitle);
    renderSubmitting(progress, step);
  }, 120);
  try {
    const result = await apiRequest('/api/submit', 'POST', {
      deviceId: getDeviceId(),
      language: S.lang,
      departmentId: S.dept,
      answers: S.a
    }, {
      coldStartRetry: true,
      onWaking: () => {
        wakingMessageActive = true;
        renderSubmitting(progress, g(U.serverWaking));
      }
    });
    // Invite a Google review only when the answers show satisfaction AND the server
    // (which also analyses the written comments) did not detect any negative signal.
    const showReview = isSatisfiedSurvey(S.a) && result?.reviewEligible !== false;
    const followUpInfo = !showReview && result?.needsFollowUp && result?.feedbackId && result?.followUpToken
      ? { feedbackId: result.feedbackId, followUpToken: result.followUpToken, saved: false, maskedPhone: '' }
      : null;
    storeCompletion(Date.now(), showReview, followUpInfo);
    renderSubmitting(100, g(U.completionTitle));
    // Doherty Threshold: stay snappy (< 250ms confirmation beat in browsers, instant in headless tests)
    const minConfirmMs = typeof requestAnimationFrame === 'function' ? 220 : 0;
    const remainingMs = Math.max(0, minConfirmMs - (Date.now() - startedAt));
    if (remainingMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, remainingMs));
    }
    renderComplete(showReview, followUpInfo);
    uiCraft()?.pulseConfirm('.completion-orbit', { tone: 'success', haptic: true });
  } catch (error) {
    console.error('Feedback submission failed:', error);
    clearInterval(progressTimer);
    progressTimer = null;
    submitting = false;
    if (error.status === 409 && error.details?.error === 'duplicate_submission') {
      const retryAfterMs = Number(error.details.retryAfterSeconds) * 1000;
      storeCompletion(Date.now() - (COOLDOWN_MS - retryAfterMs));
      renderComplete();
      return;
    }
    saveSurveyProgress();
    const offline = isAppOffline();
    if (offline) handleNetworkOffline();
    const errMark = offline
      ? '<svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><line x1="2" y1="2" x2="22" y2="22"/><path d="M8.5 16.5a5 5 0 0 1 7 0"/><path d="M2 8.82a15 15 0 0 1 4.17-2.65"/><path d="M10.66 5c4.01-.36 8.14.9 11.34 3.76"/><path d="M16.85 11.25a10 10 0 0 1 2.22 1.68"/><path d="M5 13a10 10 0 0 1 5.24-2.76"/><line x1="12" y1="20" x2="12.01" y2="20"/></svg>'
      : `<i class='bx bx-error-circle'></i>`;
    $('app').innerHTML = `<main class="submit-card screen-enter" role="alert" aria-live="assertive"><div class="submit-error-mark" aria-hidden="true">${errMark}</div><h1>${esc(g(offline ? U.offlineSubmitTitle : U.submitError))}</h1><p class="intro-copy">${esc(g(offline ? U.offlineSubmitHint : U.retryHint))}</p><button class="btn intro-start" onclick="submit()"><i class='bx bx-refresh'></i> ${esc(g(U.retrySubmit))}</button></main>`;
    return;
  } finally {
    submitting = false;
    clearInterval(progressTimer);
    progressTimer = null;
  }
}

/* ---------- Admin (#admin) ---------- */
let cohortFilter = 'all';
let adminSigningOut = false;
let adminDateFilter = 'all'; // 'all', 'today', '7d', '30d', 'custom'
let customStartDate = '';
let customEndDate = '';
let feedbackSearchQuery = '';
let feedbackServiceFilter = 'all';
let feedbackRatingFilter = 'all'; // 'all', 'sat', 'neu', 'diss'
let feedbackUrgentFilter = 'all'; // 'all', 'urgent'
let feedbackSentimentFilter = 'all'; // 'all', 'positive', 'neutral', 'negative'
let feedbackLanguageFilter = 'all'; // 'all', 'en', 'fr', 'rw', 'other'
let feedbackPage = 1;
const FEEDBACK_PAGE_SIZE = 10;
let deptSearchQuery = '';
let deptIssueFilter = 'all'; // 'all', 'delay', 'dissatisfied', 'top'
let deptSortKey = 'total'; // 'total', 'avg', 'diss', 'delay'

function getFilteredResponses() {
  const all = feedbackResponses || [];
  if (adminDateFilter === 'all') return all;
  const now = new Date();
  if (adminDateFilter === 'today') {
    const todayStr = now.toISOString().slice(0, 10);
    return all.filter((r) => r.t && new Date(r.t).toISOString().slice(0, 10) === todayStr);
  }
  if (adminDateFilter === '7d') {
    const cutoff = Date.now() - 7 * 86400000;
    return all.filter((r) => r.t && new Date(r.t).getTime() >= cutoff);
  }
  if (adminDateFilter === '30d') {
    const cutoff = Date.now() - 30 * 86400000;
    return all.filter((r) => r.t && new Date(r.t).getTime() >= cutoff);
  }
  if (adminDateFilter === 'custom') {
    return all.filter((r) => {
      if (!r.t) return false;
      const t = new Date(r.t).getTime();
      if (customStartDate) {
        const start = new Date(customStartDate + 'T00:00:00').getTime();
        if (t < start) return false;
      }
      if (customEndDate) {
        const end = new Date(customEndDate + 'T23:59:59.999').getTime();
        if (t > end) return false;
      }
      return true;
    });
  }
  return all;
}

function getDateFilterLabel() {
  if (adminDateFilter === 'today') return 'Today';
  if (adminDateFilter === '7d') return 'Last 7 Days';
  if (adminDateFilter === '30d') return 'Last 30 Days';
  if (adminDateFilter === 'custom') {
    if (customStartDate && customEndDate) return `${customStartDate} to ${customEndDate}`;
    if (customStartDate) return `From ${customStartDate}`;
    if (customEndDate) return `Up to ${customEndDate}`;
    return 'Custom Date Range';
  }
  return 'All Time';
}

function setDateFilter(filter) {
  adminDateFilter = filter;
  feedbackPage = 1;
  admin();
}

function updateCustomDates(start, end) {
  customStartDate = start;
  customEndDate = end;
  adminDateFilter = 'custom';
  feedbackPage = 1;
  admin();
}

function renderDateFilterBar(contextTitle = 'Filter by period') {
  const count = getFilteredResponses().length;
  const total = feedbackResponses.length;
  return `<div class="date-filter-bar">
    <div class="date-filter-info">
      <span class="date-filter-label"><i class='bx bx-calendar'></i> <b>Time Range:</b> ${esc(getDateFilterLabel())}</span>
      <span class="date-filter-count">(${count} of ${total} records)</span>
    </div>
    <div class="date-filter-controls">
      <div class="date-quick-pills">
        <button type="button" class="date-pill ${adminDateFilter === 'all' ? 'active' : ''}" onclick="setDateFilter('all')">All Time</button>
        <button type="button" class="date-pill ${adminDateFilter === 'today' ? 'active' : ''}" onclick="setDateFilter('today')">Today</button>
        <button type="button" class="date-pill ${adminDateFilter === '7d' ? 'active' : ''}" onclick="setDateFilter('7d')">Last 7 Days</button>
        <button type="button" class="date-pill ${adminDateFilter === '30d' ? 'active' : ''}" onclick="setDateFilter('30d')">Last 30 Days</button>
        <button type="button" class="date-pill ${adminDateFilter === 'custom' ? 'active' : ''}" onclick="setDateFilter('custom')">Custom</button>
      </div>
      <div class="date-custom-inputs" style="${adminDateFilter === 'custom' ? 'display:flex;' : 'display:none;'}">
        <input type="date" class="date-input" aria-label="Start date" id="date-start" value="${esc(customStartDate)}" onchange="updateCustomDates(this.value, $('date-end')?.value || '')">
        <span class="date-sep">to</span>
        <input type="date" class="date-input" aria-label="End date" id="date-end" value="${esc(customEndDate)}" onchange="updateCustomDates($('date-start')?.value || '', this.value)">
      </div>
    </div>
  </div>`;
}

function renderDonutChart({ title, subtitle, items, centerValue, centerLabel }) {
  const total = items.reduce((sum, item) => sum + (Number(item.value) || 0), 0);
  const size = 150;
  const strokeWidth = 24;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;

  let accumulatedPercent = 0;
  const segments = total > 0 ? items.map((item) => {
    if (!item.value) return '';
    const percent = item.value / total;
    const strokeDasharray = `${(percent * circumference).toFixed(2)} ${circumference.toFixed(2)}`;
    const strokeDashoffset = (-accumulatedPercent * circumference).toFixed(2);
    accumulatedPercent += percent;
    return `<circle cx="${size / 2}" cy="${size / 2}" r="${radius.toFixed(2)}"
      fill="none"
      stroke="${item.color}"
      stroke-width="${strokeWidth}"
      stroke-dasharray="${strokeDasharray}"
      stroke-dashoffset="${strokeDashoffset}"
      transform="rotate(-90 ${size / 2} ${size / 2})"
      class="donut-segment">
      <title>${esc(item.label)}: ${item.value} (${Math.round(percent * 100)}%)</title>
    </circle>`;
  }).join('') : `<circle cx="${size / 2}" cy="${size / 2}" r="${radius.toFixed(2)}" fill="none" stroke="#e5eaf0" stroke-width="${strokeWidth}" />`;

  const legend = items.map((item) => {
    const pct = total > 0 ? Math.round((item.value / total) * 100) : 0;
    return `<div class="chart-legend-item">
      <span class="legend-swatch" style="background:${item.color}"></span>
      <span class="legend-label" title="${esc(item.label)}">${esc(item.label)}</span>
      <b class="legend-val">${item.value} <small style="font-weight:normal;opacity:.8">(${pct}%)</small></b>
    </div>`;
  }).join('');

  return `<div class="donut-chart-card">
    <div class="donut-chart-header">
      <h4>${title}</h4>
      ${subtitle ? `<p class="hint">${subtitle}</p>` : ''}
    </div>
    <div class="donut-chart-body">
      <div class="donut-svg-wrap">
        <svg viewBox="0 0 ${size} ${size}" class="donut-svg" role="img" aria-label="${esc(title)}">
          ${segments}
        </svg>
        <div class="donut-center-info">
          <span class="donut-center-val">${esc(centerValue)}</span>
          <span class="donut-center-lbl">${esc(centerLabel)}</span>
        </div>
      </div>
      <div class="chart-legend">
        ${legend}
      </div>
    </div>
  </div>`;
}

function renderVisualBars(items, maxValue, unit = '') {
  if (!items || !items.length) return '<p class="hint">–</p>';
  return `<div class="visual-bar-chart">` +
    items.map(([label, val, color]) => {
      const num = Number(val) || 0;
      const pct = Math.min(100, Math.round((num / (maxValue || 1)) * 100));
      const barColor = color || (pct >= 75 ? '#10b981' : pct >= 45 ? '#0284c7' : pct >= 25 ? '#f59e0b' : '#e54b2b');
      return `<div class="visual-bar-row">
        <div class="vbar-meta">
          <span class="vbar-label">${esc(label)}</span>
          <div class="vbar-metrics">
            <b>${val}${unit}</b>
            ${unit !== '%' && maxValue ? `<small style="color:var(--ink-3)">(${pct}%)</small>` : ''}
          </div>
        </div>
        <div class="vbar-track">
          <div class="vbar-fill" style="width:${pct}%;background:${barColor}"></div>
        </div>
      </div>`;
    }).join('') +
    `</div>`;
}

let activeSliceNavigation = null;
let visualChartMode = 'donut'; // 'donut' | 'bar'
let statsChartMode = 'bar'; // 'bar' | 'donut'
let cardChartModes = {}; // { [chartKey]: 'donut' | 'bar' }
let presentationModeActive = false;
let presentationSlideIndex = 0;
let presentationAutoplayTimer = null;

const CHART_PALETTE = ['#10b981', '#0284c7', '#8b5cf6', '#f59e0b', '#e54b2b', '#06b6d4', '#ec4899', '#17263c', '#059669', '#d97706'];

function getEffectiveChartMode(chartKey, defaultMode = 'donut') {
  if (cardChartModes[chartKey]) return cardChartModes[chartKey];
  return defaultMode;
}

function setVisualChartMode(mode) {
  if (mode !== 'donut' && mode !== 'bar') return;
  visualChartMode = mode;
  statsChartMode = mode;
  cardChartModes = {};
  admin();
}

function setStatsChartMode(mode) {
  if (mode !== 'donut' && mode !== 'bar') return;
  statsChartMode = mode;
  visualChartMode = mode;
  cardChartModes = {};
  admin();
}

function toggleCardChartMode(chartKey, defaultMode = 'donut') {
  const current = getEffectiveChartMode(chartKey, defaultMode);
  cardChartModes[chartKey] = current === 'donut' ? 'bar' : 'donut';
  admin();
}

function stopPresentationAutoplay() {
  if (presentationAutoplayTimer !== null) {
    clearInterval(presentationAutoplayTimer);
    presentationAutoplayTimer = null;
  }
}

function openPresentationMode(startSlide = 0) {
  presentationModeActive = true;
  presentationSlideIndex = Math.max(0, Number(startSlide) || 0);
  admin();
}

function closePresentationMode() {
  stopPresentationAutoplay();
  presentationModeActive = false;
  admin();
}

function nextPresentationSlide(totalSlides = 7) {
  presentationSlideIndex = (presentationSlideIndex + 1) % Math.max(1, totalSlides);
  admin();
}

function prevPresentationSlide(totalSlides = 7) {
  const max = Math.max(1, totalSlides);
  presentationSlideIndex = (presentationSlideIndex - 1 + max) % max;
  admin();
}

function goToPresentationSlide(index) {
  presentationSlideIndex = Math.max(0, Number(index) || 0);
  admin();
}

function togglePresentationAutoplay() {
  if (presentationAutoplayTimer !== null) {
    stopPresentationAutoplay();
  } else {
    presentationAutoplayTimer = setInterval(() => {
      if (!presentationModeActive) {
        stopPresentationAutoplay();
        return;
      }
      nextPresentationSlide(7);
    }, 7000);
  }
  admin();
}

function togglePresentationFullscreen() {
  try {
    if (typeof document !== 'undefined' && document.fullscreenElement) {
      document.exitFullscreen?.();
    } else if (typeof document !== 'undefined') {
      document.documentElement?.requestFullscreen?.();
    }
  } catch (e) { }
}

function openChartDetailModal(chartKey, itemKey = 'all') {
  const dialog = $('chart-detail-dialog');
  const allFiltered = getFilteredResponses();
  const n = allFiltered.length;

  let subset = [];
  let categoryName = '';
  let sliceLabel = '';
  let sliceColor = '#e54b2b';
  let navFilter = {};

  if (chartKey === 'satisfaction') {
    categoryName = 'Overall Satisfaction Spectrum';
    const ratingMap = {
      star5: { label: '5★ Very Satisfied', filter: (r) => r.a?.q8 === 0, color: '#10b981', navRating: 'sat' },
      star4: { label: '4★ Satisfied', filter: (r) => r.a?.q8 === 1, color: '#0284c7', navRating: 'sat' },
      star3: { label: '3★ Neutral', filter: (r) => r.a?.q8 === 2, color: '#f59e0b', navRating: 'neu' },
      star2: { label: '2★ Dissatisfied', filter: (r) => r.a?.q8 === 3, color: '#ea580c', navRating: 'diss' },
      star1: { label: '1★ Very Dissatisfied', filter: (r) => r.a?.q8 === 4, color: '#e54b2b', navRating: 'diss' }
    };
    if (ratingMap[itemKey]) {
      const target = ratingMap[itemKey];
      sliceLabel = target.label;
      sliceColor = target.color;
      subset = allFiltered.filter(target.filter);
      navFilter = { rating: target.navRating };
    } else {
      sliceLabel = 'All Rated Reviews (1–5★)';
      sliceColor = '#10b981';
      subset = allFiltered.filter((r) => r.a?.q8 != null);
    }
  } else if (chartKey === 'cohorts') {
    categoryName = 'Patient Cohort Ratio';
    if (itemKey === 'new') {
      sliceLabel = 'First-Time / New Patients';
      sliceColor = '#0284c7';
      subset = allFiltered.filter((r) => r.a?.cat === 0);
      navFilter = { cohort: 'new' };
    } else if (itemKey === 'returning') {
      sliceLabel = 'Returning Patients';
      sliceColor = '#d97706';
      subset = allFiltered.filter((r) => r.a?.cat === 1);
      navFilter = { cohort: 'returning' };
    } else {
      sliceLabel = 'All Patient Cohorts';
      sliceColor = '#0284c7';
      subset = allFiltered;
    }
  } else if (chartKey === 'times') {
    categoryName = 'Visit Shifts Distribution';
    const timeMap = {
      time0: { label: 'Morning (8am–12pm)', filter: (r) => r.a?.time === 0, color: '#06b6d4' },
      time1: { label: 'Afternoon (12pm–4pm)', filter: (r) => r.a?.time === 1, color: '#3b82f6' },
      time2: { label: 'Evening (4pm–8pm)', filter: (r) => r.a?.time === 2, color: '#8b5cf6' },
      time3: { label: 'Night / Emergency', filter: (r) => r.a?.time === 3, color: '#64748b' }
    };
    if (timeMap[itemKey]) {
      const target = timeMap[itemKey];
      sliceLabel = target.label;
      sliceColor = target.color;
      subset = allFiltered.filter(target.filter);
    } else {
      sliceLabel = 'All Operating Shifts';
      sliceColor = '#3b82f6';
      subset = allFiltered;
    }
  } else if (chartKey === 'doctor') {
    categoryName = 'Doctor Care & Attentiveness';
    const docMap = {
      docYes: { label: 'Yes, Doctor Listened Attentively', filter: (r) => r.a?.q5 === 0, color: '#10b981' },
      docPart: { label: 'Doctor Was Partially Attentive', filter: (r) => r.a?.q5 === 1, color: '#f59e0b' },
      docNo: { label: 'Doctor Did Not Listen Attentively', filter: (r) => r.a?.q5 === 2, color: '#e54b2b' }
    };
    if (docMap[itemKey]) {
      const target = docMap[itemKey];
      sliceLabel = target.label;
      sliceColor = target.color;
      subset = allFiltered.filter(target.filter);
    } else {
      sliceLabel = 'All Doctor Care Evaluations';
      sliceColor = '#e54b2b';
      subset = allFiltered.filter((r) => r.a?.q5 != null);
    }
  } else if (chartKey === 'wait' || chartKey === 'delays') {
    categoryName = 'Consultation Wait Times & Delays';
    const waitMap = {
      wait0: { label: '<15 min (Prompt Consultation)', filter: (r) => r.a?.q3 === 0, color: '#10b981' },
      wait1: { label: '15–30 min (Standard Wait)', filter: (r) => r.a?.q3 === 1, color: '#0284c7' },
      wait2: { label: '30–60 min (Moderate Delay)', filter: (r) => r.a?.q3 === 2, color: '#f59e0b' },
      wait3: { label: '>60 min (Prolonged Delay)', filter: (r) => r.a?.q3 === 3, color: '#e54b2b' }
    };
    if (waitMap[itemKey]) {
      const target = waitMap[itemKey];
      sliceLabel = target.label;
      sliceColor = target.color;
      subset = allFiltered.filter(target.filter);
    } else {
      sliceLabel = 'All Consultation Wait Times';
      sliceColor = '#f59e0b';
      subset = allFiltered.filter((r) => r.a?.q3 != null);
    }
  } else if (chartKey === 'services') {
    categoryName = 'Visited Services & Review Volumes';
    if (itemKey && itemKey !== 'all') {
      sliceLabel = itemKey;
      sliceColor = '#17263c';
      subset = allFiltered.filter((r) => (r.dn || 'General medicine') === itemKey);
      navFilter = { service: itemKey };
    } else {
      sliceLabel = 'All Visited Services';
      sliceColor = '#17263c';
      subset = allFiltered;
    }
  } else if (chartKey === 'languages') {
    categoryName = 'Preferred Survey Languages';
    const langMap = {
      English: 'en',
      Français: 'fr',
      Kinyarwanda: 'rw',
      en: 'en',
      fr: 'fr',
      rw: 'rw'
    };
    const code = langMap[itemKey];
    if (code) {
      sliceLabel = `${itemKey} Survey Submissions`;
      sliceColor = '#2563eb';
      subset = allFiltered.filter((r) => r.l === code);
    } else {
      sliceLabel = 'All Survey Languages';
      sliceColor = '#2563eb';
      subset = allFiltered;
    }
  } else {
    categoryName = 'Visual Analytics Breakdown';
    sliceLabel = itemKey && itemKey !== 'all' ? String(itemKey) : 'All Filtered Records';
    sliceColor = '#0284c7';
    subset = allFiltered;
  }

  activeSliceNavigation = navFilter;

  const count = subset.length;
  const pct = n > 0 ? Math.round((count / n) * 100) : 0;
  const s8 = subset.filter((r) => r.a?.q8 != null).map((r) => 5 - r.a.q8);
  const avgSat = s8.length ? (s8.reduce((a, b) => a + b, 0) / s8.length).toFixed(1) : '–';
  const newCount = subset.filter((r) => r.a?.cat === 0).length;
  const retCount = subset.filter((r) => r.a?.cat === 1).length;
  const withComments = subset.filter((r) => (r.a?.q9 && r.a.q9.trim()) || (r.a?.q10 && r.a.q10.trim()));

  const deptFreq = {};
  subset.forEach((r) => {
    const d = r.dn || 'General medicine';
    deptFreq[d] = (deptFreq[d] || 0) + 1;
  });
  const topDeptEntry = Object.entries(deptFreq).sort((a, b) => b[1] - a[1])[0];
  const topDeptStr = topDeptEntry ? `${topDeptEntry[0]} (${topDeptEntry[1]})` : '–';

  const badgeEl = $('chart-detail-badge');
  if (badgeEl) {
    badgeEl.textContent = categoryName;
    badgeEl.style.backgroundColor = `${sliceColor}18`;
    badgeEl.style.color = sliceColor;
    badgeEl.style.borderColor = `${sliceColor}40`;
  }
  const titleEl = $('chart-detail-title');
  if (titleEl) titleEl.textContent = sliceLabel;
  const subtitleEl = $('chart-detail-subtitle');
  if (subtitleEl) subtitleEl.textContent = `Detailed breakdown for active range: ${getDateFilterLabel()} • ${count} of ${n} responses (${pct}%)`;
  const countEl = $('chart-detail-count');
  if (countEl) countEl.textContent = count;

  const statsEl = $('chart-detail-stats');
  if (statsEl) {
    statsEl.innerHTML = `
      <div class="chart-stat-tile">
        <span class="cst-num" style="color:${sliceColor}">${count}</span>
        <span class="cst-lbl">Total Responses (${pct}%)</span>
      </div>
      <div class="chart-stat-tile">
        <span class="cst-num" style="color:var(--navy)">${avgSat} <small style="font-size:13px;font-weight:normal">/ 5.0</small></span>
        <span class="cst-lbl">Average Satisfaction</span>
      </div>
      <div class="chart-stat-tile">
        <span class="cst-num" style="color:var(--navy)">${newCount} / ${retCount}</span>
        <span class="cst-lbl">New vs. Returning</span>
      </div>
      <div class="chart-stat-tile">
        <span class="cst-num" style="font-size:14px;color:var(--ink);">${esc(topDeptStr)}</span>
        <span class="cst-lbl">Top Visited Service</span>
      </div>
      <div class="chart-stat-tile">
        <span class="cst-num" style="color:var(--red)">${withComments.length}</span>
        <span class="cst-lbl">Written Comments</span>
      </div>
    `;
  }

  const recordsEl = $('chart-detail-records');
  if (recordsEl) {
    if (!count) {
      recordsEl.innerHTML = `<div class="chart-record-empty"><p class="hint">No matching responses found for this slice within ${esc(getDateFilterLabel())}.</p></div>`;
    } else {
      const waitOptions = ['<15 min', '15–30 min', '30–60 min', '>60 min'];
      const shiftOptions = ['Morning (8am–12pm)', 'Afternoon (12pm–4pm)', 'Evening (4pm–8pm)', 'Night / Emergency'];
      recordsEl.innerHTML = subset.map((r, idx) => {
        const timeStr = r.submitted_at ? new Date(r.submitted_at).toLocaleString() : 'Recent';
        const star = r.a?.q8 != null ? 5 - r.a.q8 : null;
        const starColor = star >= 4 ? '#10b981' : star === 3 ? '#f59e0b' : '#e54b2b';
        const starLabel = star ? `${star}★ Rating` : 'Not Rated';
        const cohortLabel = r.a?.cat === 0 ? 'First-Time Patient' : 'Returning Patient';
        const shiftLabel = r.a?.time != null ? shiftOptions[r.a.time] : '';
        const waitLabel = r.a?.q3 != null ? `Wait: ${waitOptions[r.a.q3] || '–'}` : '';
        const comment = [r.a?.q9, r.a?.q10].filter((x) => x && x.trim()).join(' — ');

        return `<div class="chart-record-card">
          <div class="chart-record-header">
            <div class="chart-record-dept">
              <b>#${idx + 1} ${esc(r.dn || 'General medicine')}</b>
              <small class="hint"><i class='bx bx-time'></i> ${esc(timeStr)}</small>
            </div>
            <div class="chart-record-badges">
              <span class="chart-record-pill" style="color:${starColor};background:${starColor}15;border-color:${starColor}35;"><i class='bx bxs-star'></i> ${starLabel}</span>
              <span class="chart-record-pill cohort"><i class='bx bx-user'></i> ${cohortLabel}</span>
              ${shiftLabel ? `<span class="chart-record-pill shift"><i class='bx bx-time-five'></i> ${esc(shiftLabel)}</span>` : ''}
              ${waitLabel ? `<span class="chart-record-pill wait">${esc(waitLabel)}</span>` : ''}
            </div>
          </div>
          ${comment ? `<div class="chart-record-comment"><i class='bx bxs-quote-left'></i> <span>"${esc(comment)}"</span></div>` : ''}
        </div>`;
      }).join('');
    }
  }

  if (dialog && typeof dialog.showModal === 'function') {
    dialog.showModal();
  }
}

function closeChartDetailModal() {
  const dialog = $('chart-detail-dialog');
  if (dialog && typeof dialog.close === 'function') {
    dialog.close();
  }
}

function goToFeedbacksSlice() {
  closeChartDetailModal();
  if (activeSliceNavigation) {
    if (activeSliceNavigation.rating) feedbackRatingFilter = activeSliceNavigation.rating;
    if (activeSliceNavigation.cohort) cohortFilter = activeSliceNavigation.cohort;
    if (activeSliceNavigation.service) feedbackServiceFilter = activeSliceNavigation.service;
  }
  tab = 'feedbacks';
  admin();
}

function renderCardModeToggle(chartKey, defaultMode = 'donut') {
  const mode = getEffectiveChartMode(chartKey, defaultMode);
  return `<div class="chart-type-toggle" onclick="event.stopPropagation()" role="group" aria-label="Switch chart type">
    <button type="button" class="chart-type-btn ${mode === 'donut' ? 'active' : ''}" onclick="event.stopPropagation();cardChartModes['${chartKey}']='donut';admin()" title="Switch to Donut Chart"><i class='bx bx-pie-chart-alt-2'></i> Donut</button>
    <button type="button" class="chart-type-btn ${mode === 'bar' ? 'active' : ''}" onclick="event.stopPropagation();cardChartModes['${chartKey}']='bar';admin()" title="Switch to Bar Chart"><i class='bx bx-bar-chart-alt-2'></i> Bar</button>
  </div>`;
}

function renderLargeVisualBarChart({ chartKey, title, subtitle, items, centerValue, centerLabel, defaultMode = 'donut', unit = '' }) {
  const total = items.reduce((sum, item) => sum + (Number(item.value) || 0), 0);
  const maxVal = Math.max(1, ...items.map((item) => Number(item.value) || 0));

  const columns = items.map((item) => {
    const val = Number(item.value) || 0;
    const pct = unit === '%' ? Math.min(100, Math.round(val)) : (total > 0 ? Math.round((val / total) * 100) : 0);
    const heightPct = Math.max(val > 0 ? 8 : 2, Math.min(100, Math.round((val / maxVal) * 100)));
    return `<div class="vcol-item" onclick="event.stopPropagation();openChartDetailModal('${chartKey}','${esc(item.key || item.label || '')}')" role="button" tabindex="0" title="${esc(item.label)}: ${val}${unit} (${pct}%) – Click to view details">
      <span class="vcol-val">${val}${unit}</span>
      <div class="vcol-track">
        <div class="vcol-fill" style="height:${heightPct}%;background:${item.color}"></div>
      </div>
      <span class="vcol-lbl" title="${esc(item.label)}">${esc(item.label)}</span>
    </div>`;
  }).join('');

  const legend = items.map((item) => {
    const val = Number(item.value) || 0;
    const pct = unit === '%' ? Math.min(100, Math.round(val)) : (total > 0 ? Math.round((val / total) * 100) : 0);
    const barPct = Math.min(100, Math.round((val / maxVal) * 100));
    return `<div class="big-legend-item" onclick="event.stopPropagation();openChartDetailModal('${chartKey}','${esc(item.key || item.label || '')}')" role="button" tabindex="0" title="Click to view details for ${esc(item.label)}">
      <div class="big-legend-row">
        <div class="big-legend-left">
          <span class="big-legend-swatch" style="background:${item.color}"></span>
          <span>${esc(item.label)}</span>
        </div>
        <div class="big-legend-right">
          <span>${val}${unit}</span>
          ${unit !== '%' ? `<small style="color:var(--ink-3);font-weight:normal">(${pct}%)</small>` : ''}
        </div>
      </div>
      <div class="big-legend-track">
        <div class="big-legend-fill" style="width:${barPct}%;background:${item.color}"></div>
      </div>
    </div>`;
  }).join('');

  return `<div class="big-donut-card big-bar-card" onclick="openChartDetailModal('${chartKey}','all')" role="region" aria-label="${esc(title)}">
    <div class="big-donut-header">
      <div class="big-donut-header-left">
        <h4>${title}</h4>
        ${subtitle ? `<p class="hint">${subtitle}</p>` : ''}
      </div>
      <div class="big-donut-header-actions">
        ${renderCardModeToggle(chartKey, defaultMode)}
        <span class="big-donut-click-hint"><i class='bx bx-search-alt'></i> View Details</span>
      </div>
    </div>
    <div class="big-donut-body big-bar-body">
      <div class="vertical-bar-stage">
        <div class="vcol-summary-badge">
          <span class="vcol-summary-val">${esc(centerValue)}</span>
          <span class="vcol-summary-lbl">${esc(centerLabel)}</span>
        </div>
        <div class="vcol-chart-grid">
          ${columns}
        </div>
      </div>
      <div class="big-donut-legend">
        ${legend}
      </div>
    </div>
  </div>`;
}

function renderLargeVisualDonut({ chartKey, title, subtitle, items, centerValue, centerLabel, defaultMode }) {
  const baseMode = defaultMode || visualChartMode || 'donut';
  const effectiveMode = getEffectiveChartMode(chartKey, baseMode);
  if (effectiveMode === 'bar') {
    return renderLargeVisualBarChart({ chartKey, title, subtitle, items, centerValue, centerLabel, defaultMode: baseMode });
  }

  const total = items.reduce((sum, item) => sum + (Number(item.value) || 0), 0);
  const size = 220;
  const strokeWidth = 32;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;

  let accumulatedPercent = 0;
  const segments = total > 0 ? items.map((item) => {
    if (!item.value) return '';
    const percent = item.value / total;
    const strokeDasharray = `${(percent * circumference).toFixed(2)} ${circumference.toFixed(2)}`;
    const strokeDashoffset = (-accumulatedPercent * circumference).toFixed(2);
    accumulatedPercent += percent;
    return `<circle cx="${size / 2}" cy="${size / 2}" r="${radius.toFixed(2)}"
      fill="none"
      stroke="${item.color}"
      stroke-width="${strokeWidth}"
      stroke-dasharray="${strokeDasharray}"
      stroke-dashoffset="${strokeDashoffset}"
      transform="rotate(-90 ${size / 2} ${size / 2})"
      class="donut-segment"
      onclick="event.stopPropagation();openChartDetailModal('${chartKey}','${item.key || ''}')"
      role="button"
      tabindex="0">
      <title>${esc(item.label)}: ${item.value} (${Math.round(percent * 100)}%) – Click to view details</title>
    </circle>`;
  }).join('') : `<circle cx="${size / 2}" cy="${size / 2}" r="${radius.toFixed(2)}" fill="none" stroke="#e5eaf0" stroke-width="${strokeWidth}" />`;

  const legend = items.map((item) => {
    const val = Number(item.value) || 0;
    const pct = total > 0 ? Math.round((val / total) * 100) : 0;
    return `<div class="big-legend-item" onclick="event.stopPropagation();openChartDetailModal('${chartKey}','${item.key || ''}')" role="button" tabindex="0" title="Click to view details for ${esc(item.label)}">
      <div class="big-legend-row">
        <div class="big-legend-left">
          <span class="big-legend-swatch" style="background:${item.color}"></span>
          <span>${esc(item.label)}</span>
        </div>
        <div class="big-legend-right">
          <span>${val}</span>
          <small style="color:var(--ink-3);font-weight:normal">(${pct}%)</small>
        </div>
      </div>
      <div class="big-legend-track">
        <div class="big-legend-fill" style="width:${pct}%;background:${item.color}"></div>
      </div>
    </div>`;
  }).join('');

  return `<div class="big-donut-card" onclick="openChartDetailModal('${chartKey}','all')" role="region" aria-label="${esc(title)}">
    <div class="big-donut-header">
      <div class="big-donut-header-left">
        <h4>${title}</h4>
        ${subtitle ? `<p class="hint">${subtitle}</p>` : ''}
      </div>
      <div class="big-donut-header-actions">
        ${renderCardModeToggle(chartKey, baseMode)}
        <span class="big-donut-click-hint"><i class='bx bx-search-alt'></i> View Details</span>
      </div>
    </div>
    <div class="big-donut-body">
      <div class="big-donut-svg-wrap">
        <svg viewBox="0 0 ${size} ${size}" class="big-donut-svg" role="img" aria-label="${esc(title)}">
          ${segments}
        </svg>
        <div class="big-donut-center" onclick="event.stopPropagation();openChartDetailModal('${chartKey}','all')" style="cursor:pointer;pointer-events:auto;" title="Click to view full dataset">
          <span class="big-donut-center-val">${esc(centerValue)}</span>
          <span class="big-donut-center-lbl">${esc(centerLabel)}</span>
        </div>
      </div>
      <div class="big-donut-legend">
        ${legend}
      </div>
    </div>
  </div>`;
}

function renderSwitchableBreakdownCard({ chartKey, title, subtitle, items, maxValue, unit = '', defaultMode = 'bar', centerValue, centerLabel }) {
  const effectiveMode = getEffectiveChartMode(chartKey, defaultMode);
  const normalizedItems = (items || []).map(([label, val, color], idx) => ({
    key: label,
    label,
    value: Number(val) || 0,
    color: color && color !== '#17263c' ? color : CHART_PALETTE[idx % CHART_PALETTE.length]
  }));
  const total = normalizedItems.reduce((sum, item) => sum + item.value, 0);
  const cVal = centerValue != null ? centerValue : (unit === '%' && normalizedItems.length ? `${Math.round(total / normalizedItems.length)}%` : `${total}`);
  const cLbl = centerLabel || (unit === '%' ? 'Avg Score' : 'Total Count');

  if (effectiveMode === 'donut') {
    return `<div class="chart-card-full switchable-chart-card">
      <div class="big-donut-header">
        <div class="big-donut-header-left">
          <h3>${title}</h3>
          ${subtitle ? `<p class="hint" style="margin:2px 0 0">${subtitle}</p>` : ''}
        </div>
        <div class="big-donut-header-actions">
          ${renderCardModeToggle(chartKey, defaultMode)}
        </div>
      </div>
      ${normalizedItems.length ? renderDonutChart({
      title: '',
      subtitle: '',
      items: normalizedItems,
      centerValue: cVal,
      centerLabel: cLbl
    }) : '<p class="hint">–</p>'}
    </div>`;
  }

  return `<div class="chart-card-full switchable-chart-card">
    <div class="big-donut-header">
      <div class="big-donut-header-left">
        <h3>${title}</h3>
        ${subtitle ? `<p class="hint" style="margin:2px 0 0">${subtitle}</p>` : ''}
      </div>
      <div class="big-donut-header-actions">
        ${renderCardModeToggle(chartKey, defaultMode)}
      </div>
    </div>
    ${renderVisualBars(items, maxValue, unit)}
  </div>`;
}

function renderChartModeSwitcherBar(activeMode, contextName = 'Visual Charts') {
  return `<div class="chart-mode-bar">
    <div class="chart-mode-info">
      <span class="chart-mode-badge"><i class='bx bx-slider-alt'></i> Visualization Mode</span>
      <div>
        <h4>${esc(contextName)}: Switch Between Bar Charts &amp; Donuts</h4>
        <p class="hint" style="margin:0">Toggle all charts at once or switch individual cards between Donut and Bar chart views.</p>
      </div>
    </div>
    <div class="chart-mode-actions">
      <div class="filter-pills" role="group" aria-label="Global chart visualization style">
        <button type="button" class="filter-pill ${activeMode === 'donut' ? 'active' : ''}" onclick="setVisualChartMode('donut')"><i class='bx bx-pie-chart-alt-2'></i> Donut Charts</button>
        <button type="button" class="filter-pill ${activeMode === 'bar' ? 'active' : ''}" onclick="setVisualChartMode('bar')"><i class='bx bx-bar-chart-alt-2'></i> Bar Charts</button>
      </div>
      <button type="button" class="adm-btn" onclick="openPresentationMode()"><i class='bx bx-tv'></i> Presentation Mode</button>
      <button type="button" class="adm-btn primary" onclick="exportPptx('visuals')"><i class='bx bx-slideshow'></i> Export Visuals PPTX</button>
    </div>
  </div>`;
}

function chartsUI() {
  const allR = feedbackResponses;
  const tools = `<div class=card><h3>${adminSession?.isAdmin ? 'Management Tools' : 'Reports'}</h3><div class=tools><button class="adm-btn primary" onclick="exportExcel('full')"><i class='bx bx-download'></i> Export Filtered Dataset XLSX</button><button class="adm-btn primary" onclick="exportPptx('visuals')"><i class='bx bx-slideshow'></i> Export Visual Charts PPTX</button><button class="adm-btn" onclick="openPresentationMode()"><i class='bx bx-tv'></i> Presentation Mode</button></div></div>`;
  if (!allR.length) {
    return `<div class="card"><p class="hint">No responses recorded yet to plot charts.</p></div>` + tools;
  }

  const dateFiltered = getFilteredResponses();
  const dateBarHtml = renderDateFilterBar('Statistics & Visual Charts');
  if (!dateFiltered.length) {
    return dateBarHtml + `<div class="card"><p class="hint">No responses recorded for ${esc(getDateFilterLabel())}. Try selecting "All Time" or adjusting the date range.</p><button class="adm-btn primary" onclick="setDateFilter('all')">Reset to All Time</button></div>` + tools;
  }

  const newCount = dateFiltered.filter((r) => r.a?.cat === 0).length;
  const retCount = dateFiltered.filter((r) => r.a?.cat === 1).length;
  const R = cohortFilter === 'new' ? dateFiltered.filter((r) => r.a?.cat === 0) : cohortFilter === 'returning' ? dateFiltered.filter((r) => r.a?.cat === 1) : dateFiltered;
  const n = R.length;

  const s8 = R.filter((r) => r.a.q8 != null).map((r) => 5 - r.a.q8);
  const avg = s8.length ? (s8.reduce((a, b) => a + b, 0) / s8.length).toFixed(1) : '–';
  const pos = s8.length ? Math.round(s8.filter((x) => x >= 4).length / s8.length * 100) : 0;
  const neg = s8.length ? Math.round(s8.filter((x) => x <= 2).length / s8.length * 100) : 0;

  // Chart 1: Satisfaction Spectrum
  const star5 = R.filter((r) => r.a?.q8 === 0).length;
  const star4 = R.filter((r) => r.a?.q8 === 1).length;
  const star3 = R.filter((r) => r.a?.q8 === 2).length;
  const star2 = R.filter((r) => r.a?.q8 === 3).length;
  const star1 = R.filter((r) => r.a?.q8 === 4).length;
  const bigDonutSatisfaction = renderLargeVisualDonut({
    chartKey: 'satisfaction',
    title: `<i class='bx bx-star' style="color:#10b981"></i> Overall Satisfaction Spectrum`,
    subtitle: '5-point star rating breakdown across patient reviews',
    items: [
      { key: 'star5', label: '5★ Very Satisfied', value: star5, color: '#10b981' },
      { key: 'star4', label: '4★ Satisfied', value: star4, color: '#0284c7' },
      { key: 'star3', label: '3★ Neutral', value: star3, color: '#f59e0b' },
      { key: 'star2', label: '2★ Dissatisfied', value: star2, color: '#ea580c' },
      { key: 'star1', label: '1★ Very Dissatisfied', value: star1, color: '#e54b2b' }
    ],
    centerValue: `${pos}%`,
    centerLabel: 'Satisfied (4-5★)',
    defaultMode: visualChartMode
  });

  // Chart 2: Cohorts Ratio
  const bigDonutCohorts = renderLargeVisualDonut({
    chartKey: 'cohorts',
    title: `<i class='bx bx-user-pin' style="color:#0284c7"></i> Patient Cohort Ratio`,
    subtitle: 'First-time visitors vs. returning patients distribution',
    items: [
      { key: 'new', label: 'First-Time Patients', value: newCount, color: '#0284c7' },
      { key: 'returning', label: 'Returning Patients', value: retCount, color: '#d97706' }
    ],
    centerValue: `${dateFiltered.length}`,
    centerLabel: 'Submissions',
    defaultMode: visualChartMode
  });

  // Chart 3: Visit Times
  const time0 = R.filter((r) => r.a?.time === 0).length;
  const time1 = R.filter((r) => r.a?.time === 1).length;
  const time2 = R.filter((r) => r.a?.time === 2).length;
  const time3 = R.filter((r) => r.a?.time === 3).length;
  const bigDonutVisitTimes = renderLargeVisualDonut({
    chartKey: 'times',
    title: `<i class='bx bx-time-five' style="color:#8b5cf6"></i> Visit Shifts Distribution`,
    subtitle: 'Patient attendance across day and night operational shifts',
    items: [
      { key: 'time0', label: 'Morning (8am–12pm)', value: time0, color: '#06b6d4' },
      { key: 'time1', label: 'Afternoon (12pm–4pm)', value: time1, color: '#3b82f6' },
      { key: 'time2', label: 'Evening (4pm–8pm)', value: time2, color: '#8b5cf6' },
      { key: 'time3', label: 'Night / Emergency', value: time3, color: '#64748b' }
    ],
    centerValue: `${n}`,
    centerLabel: 'Visits',
    defaultMode: visualChartMode
  });

  // Chart 4: Doctor Care & Attentiveness
  const docYes = R.filter((r) => r.a?.q5 === 0).length;
  const docPart = R.filter((r) => r.a?.q5 === 1).length;
  const docNo = R.filter((r) => r.a?.q5 === 2).length;
  const docTotal = docYes + docPart + docNo;
  const docPct = docTotal > 0 ? Math.round((docYes / docTotal) * 100) : 0;
  const bigDonutDoctor = renderLargeVisualDonut({
    chartKey: 'doctor',
    title: `<i class='bx bx-heart' style="color:#e54b2b"></i> Doctor Care & Attentiveness`,
    subtitle: 'Did doctor listen attentively and answer your questions?',
    items: [
      { key: 'docYes', label: 'Yes, Attentive', value: docYes, color: '#10b981' },
      { key: 'docPart', label: 'Partially Attentive', value: docPart, color: '#f59e0b' },
      { key: 'docNo', label: 'Not Attentive', value: docNo, color: '#e54b2b' }
    ],
    centerValue: `${docPct}%`,
    centerLabel: 'Attentive',
    defaultMode: visualChartMode
  });

  // Chart 5: Consultation Wait Time & Delay Severity
  const wait0 = R.filter((r) => r.a?.q3 === 0).length;
  const wait1 = R.filter((r) => r.a?.q3 === 1).length;
  const wait2 = R.filter((r) => r.a?.q3 === 2).length;
  const wait3 = R.filter((r) => r.a?.q3 === 3).length;
  const waitTotal = wait0 + wait1 + wait2 + wait3;
  const delayedCount = wait2 + wait3;
  const delayPct = waitTotal > 0 ? Math.round((delayedCount / waitTotal) * 100) : 0;
  const bigDonutWaitTimes = renderLargeVisualDonut({
    chartKey: 'wait',
    title: `<i class='bx bx-timer' style="color:#f59e0b"></i> Doctor Wait Time & Delays`,
    subtitle: 'Waiting duration before doctor consultation (<15m prompt to >60m delay)',
    items: [
      { key: 'wait0', label: '<15 min (Prompt)', value: wait0, color: '#10b981' },
      { key: 'wait1', label: '15–30 min (Standard)', value: wait1, color: '#0284c7' },
      { key: 'wait2', label: '30–60 min (Moderate Delay)', value: wait2, color: '#f59e0b' },
      { key: 'wait3', label: '>60 min (Prolonged Delay)', value: wait3, color: '#e54b2b' }
    ],
    centerValue: `${delayPct}%`,
    centerLabel: 'Delayed (>30m)',
    defaultMode: visualChartMode
  });

  // Visual Bar data helpers
  const tl = (f, lb) => {
    const m = {};
    R.forEach((r) => [].concat(f(r)).forEach((x) => {
      if (x != null && x !== '') m[x] = (m[x] || 0) + 1;
    }));
    return Object.entries(m).map(([k, v]) => [lb ? lb(k) : k, v]).sort((a, b) => b[1] - a[1]);
  };
  const q = (k, ex) => tl((r) => r.a[k], (v) => Q[k].o[+v][0]).filter((e) => !ex || e[0] !== Q[k].o[Q[k].o.length - 1][0]);
  const good = (k) => {
    const v = R.filter((r) => r.a[k] != null);
    return v.length ? Math.round(v.filter((r) => r.a[k] <= 1).length / v.length * 100) : 0;
  };

  const deptBars = tl((r) => r.dn).slice(0, 10).map(([k, v], idx) => [k, v, CHART_PALETTE[idx % CHART_PALETTE.length]]);
  const waitTimes = q('q3').map(([k, v]) => [k, v, k.toLowerCase().includes('less') || k.includes('15') ? '#10b981' : k.includes('30') ? '#0284c7' : k.includes('60') ? '#f59e0b' : '#e54b2b']);
  const delayHotspots = q('q4', 1).map(([k, v], idx) => [k, v, idx === 0 ? '#e54b2b' : idx === 1 ? '#ea580c' : '#f59e0b']);
  const issueHotspots = q('q6', 1).map(([k, v], idx) => [k, v, idx === 0 ? '#ea580c' : idx === 1 ? '#e54b2b' : '#d97706']);
  const qualityScores = [
    ['Reception Staff Care & Courtesy', good('q1'), '#059669'],
    ['Cashier & Billing Efficiency', good('q2'), '#0284c7'],
    ['Hospital Cleanliness & Hygiene', good('q7'), '#10b981']
  ];
  const langBars = tl((r) => r.l, (v) => ({ en: 'English', fr: 'Français', rw: 'Kinyarwanda' }[v])).map(([k, v], idx) => [k, v, ['#2563eb', '#8b5cf6', '#059669'][idx % 3]]);

  const filterBarHtml = `<div class="filter-bar">
    <div>
      <h3 style="margin:0"><i class='bx bx-filter-alt'></i> Patient Cohort Slice</h3>
      <p class="hint" style="margin:2px 0 0">Filter visual charts by patient visit type.</p>
    </div>
    <div class="filter-pills">
      <button class="filter-pill ${cohortFilter === 'all' ? 'active' : ''}" onclick="cohortFilter='all';admin()">All Patients (${dateFiltered.length})</button>
      <button class="filter-pill ${cohortFilter === 'new' ? 'active' : ''}" onclick="cohortFilter='new';admin()">First-Time (${newCount})</button>
      <button class="filter-pill ${cohortFilter === 'returning' ? 'active' : ''}" onclick="cohortFilter='returning';admin()">Returning (${retCount})</button>
    </div>
  </div>`;

  const modeSwitcherHtml = renderChartModeSwitcherBar(visualChartMode, 'Visual Charts & Breakdown');
  const breakdownDefault = cardChartModes.__globalSet ? visualChartMode : (visualChartMode === 'bar' ? 'bar' : 'bar');

  return dateBarHtml +
    filterBarHtml +
    modeSwitcherHtml +
    `<div class="kpis">
      <div class="kpi"><b>${n}</b>${cohortFilter === 'new' ? 'New Patient' : cohortFilter === 'returning' ? 'Returning' : 'Total'} Responses</div>
      <div class="kpi"><b>${avg}/5</b>Avg Satisfaction</div>
      <div class="kpi"><b>${pos}%</b>Satisfied (4–5★)</div>
      <div class="kpi"><b>${neg}%</b>Dissatisfied (≤2★)</div>
    </div>` +
    `<div class="big-donut-grid">
      ${bigDonutSatisfaction}
      ${bigDonutWaitTimes}
      ${bigDonutCohorts}
      ${bigDonutVisitTimes}
      ${bigDonutDoctor}
    </div>` +
    renderSwitchableBreakdownCard({
      chartKey: 'services',
      title: `<i class='bx bx-buildings'></i> Visited Services & Review Volumes`,
      subtitle: 'Patient review counts by outpatient department or clinical service.',
      items: deptBars,
      maxValue: deptBars[0]?.[1] || 1,
      unit: ' reviews',
      defaultMode: breakdownDefault,
      centerValue: `${n}`,
      centerLabel: 'Reviews'
    }) +
    renderSwitchableBreakdownCard({
      chartKey: 'wait_breakdown',
      title: `<i class='bx bx-timer'></i> Doctor Wait Time Breakdown`,
      subtitle: 'How long patients waited before being attended to by the doctor.',
      items: waitTimes,
      maxValue: n,
      defaultMode: breakdownDefault,
      centerValue: `${delayPct}%`,
      centerLabel: 'Delayed'
    }) +
    renderSwitchableBreakdownCard({
      chartKey: 'delay_hotspots',
      title: `<i class='bx bx-alarm-exclamation' style="color:#e54b2b"></i> Operational Delay Hotspots`,
      subtitle: 'Service points where patients encountered excessive waiting or bottlenecks.',
      items: delayHotspots,
      maxValue: n,
      defaultMode: breakdownDefault,
      centerLabel: 'Delay Reports'
    }) +
    renderSwitchableBreakdownCard({
      chartKey: 'issue_hotspots',
      title: `<i class='bx bx-error-circle' style="color:#ea580c"></i> Service Friction & Incident Points`,
      subtitle: 'Specific hospital units where patients reported an unpleasant or unsatisfactory experience.',
      items: issueHotspots,
      maxValue: n,
      defaultMode: breakdownDefault,
      centerLabel: 'Incidents'
    }) +
    renderSwitchableBreakdownCard({
      chartKey: 'quality_benchmark',
      title: `<i class='bx bx-shield-check' style="color:#059669"></i> Touchpoint Quality Benchmark (% Rated Good/Excellent)`,
      subtitle: 'Percentage of positive ratings across reception, billing, and general facility cleanliness.',
      items: qualityScores,
      maxValue: 100,
      unit: '%',
      defaultMode: breakdownDefault,
      centerLabel: 'Benchmark'
    }) +
    renderSwitchableBreakdownCard({
      chartKey: 'languages',
      title: `<i class='bx bx-globe'></i> Patient Preferred Survey Languages`,
      subtitle: 'Language distribution chosen by respondents for feedback submission.',
      items: langBars,
      maxValue: n,
      unit: ' patients',
      defaultMode: breakdownDefault,
      centerValue: `${n}`,
      centerLabel: 'Respondents'
    }) +
    tools;
}

function admin() {
  currentSurveyView = 'admin';
  langMenuOpen = false;
  teardownScrollPrompt();
  const h = `<div class="wrap adm"><div class="adm-header">
    <div class="adm-brand">
      <img src="logo.svg" alt="DMC" width="760" height="221" decoding="async">
      <div class="adm-title">
        <span>Executive Quality Dashboard</span>
        <h2>Patient Experience & OPD Performance</h2>
      </div>
    </div>
    <div class="adm-actions">
      ${adminSession && adminDataLoaded ? `<button class="adm-btn" type="button" onclick="openPresentationMode()"><i class='bx bx-tv'></i> Presentation Mode</button><button class="adm-btn primary" type="button" onclick="exportPptx('visuals')"><i class='bx bx-slideshow'></i> Export PPTX</button>` : ''}
      <button class="adm-btn" onclick="location.hash=''"><i class='bx bx-arrow-back'></i> Patient App</button>
      ${adminSession ? `<span class="admin-user-name">${esc(adminSession.user.name || adminSession.user.username || '')}</span><button class="adm-btn" onclick="signOutAdmin()" ${adminSigningOut ? 'disabled' : ''}>${adminSigningOut ? "<i class='bx bx-loader-alt bx-spin'></i> Signing out…" : "<i class='bx bx-log-out'></i> Sign out"}</button>` : ''}
    </div>
  </div>`;
  if (adminLoading) {
    $('app').innerHTML = `<div class="wrap adm adm-loading-wrap">
      <div class="adm-header adm-loading-header">
        <div class="adm-brand">
          <div class="brand-reveal-stage adm-loading-logo-stage" aria-hidden="true">
            <img src="logo.svg" alt="DMC" width="760" height="221" decoding="async">
            <video class="brand-reveal-video" src="logo-reveal.mp4" autoplay muted playsinline webkit-playsinline disablepictureinpicture disableremoteplayback tabindex="-1" aria-hidden="true" onplaying="this.parentElement.classList.add('video-playing')" onended="this.parentElement.classList.remove('video-playing');this.style.display='none';" onerror="this.parentElement.classList.remove('video-playing');this.style.display='none';"></video>
          </div>
          <div class="adm-title"><span>Executive Quality Dashboard</span><h2>Patient Experience &amp; OPD Performance</h2></div>
        </div>
        <div class="adm-actions" aria-hidden="true"><span class="adm-loading-action"></span><span class="adm-loading-action short"></span></div>
      </div>
      <div class="adm-loading-status" role="status" aria-live="polite"><span class="adm-loading-status-dot"></span><span>Loading secure dashboard data…</span></div>
      <div class="adm-loading-tabs" aria-hidden="true">
        <span><i class="dmc-skel-line"></i></span><span><i class="dmc-skel-line"></i></span>
        <span><i class="dmc-skel-line"></i></span><span><i class="dmc-skel-line"></i></span>
        <span><i class="dmc-skel-line"></i></span><span><i class="dmc-skel-line"></i></span>
        <span><i class="dmc-skel-line"></i></span><span><i class="dmc-skel-line"></i></span>
      </div>
      <div class="adm-loading-date" aria-hidden="true"><span class="dmc-skel-line sm"></span><span class="dmc-skel-line md"></span></div>
      <div class="adm-loading-filter" aria-hidden="true">
        <div><span class="dmc-skel-line md"></span><span class="dmc-skel-line sm"></span></div>
        <div class="adm-loading-filter-pills"><span></span><span></span><span></span></div>
      </div>
      <div class="adm-loading-kpis" aria-hidden="true">
        <div class="dmc-skel-card"><span class="dmc-skel-line sm"></span><span class="dmc-skel-line lg"></span></div>
        <div class="dmc-skel-card"><span class="dmc-skel-line sm"></span><span class="dmc-skel-line lg"></span></div>
        <div class="dmc-skel-card"><span class="dmc-skel-line sm"></span><span class="dmc-skel-line lg"></span></div>
        <div class="dmc-skel-card"><span class="dmc-skel-line sm"></span><span class="dmc-skel-line lg"></span></div>
      </div>
      <section class="adm-loading-panel" aria-hidden="true">
        <div class="adm-loading-panel-heading"><span class="dmc-skel-line md"></span><span class="dmc-skel-line sm"></span></div>
        <div class="adm-loading-cohorts">
          <div class="adm-loading-cohort"><span class="dmc-skel-line md"></span><div class="adm-loading-metrics"><span></span><span></span><span></span><span></span></div></div>
          <div class="adm-loading-cohort"><span class="dmc-skel-line md"></span><div class="adm-loading-metrics"><span></span><span></span><span></span><span></span></div></div>
        </div>
      </section>
      <div class="adm-loading-chart-grid" aria-hidden="true">
        <section class="adm-loading-panel">
          <div class="adm-loading-panel-heading"><span class="dmc-skel-line md"></span><span class="dmc-skel-line sm"></span></div>
          <div class="adm-loading-chart">
            <div class="adm-loading-donut"></div>
            <div class="adm-loading-legend"><span></span><span></span><span></span><span></span></div>
          </div>
        </section>
        <section class="adm-loading-panel">
          <div class="adm-loading-panel-heading"><span class="dmc-skel-line md"></span><span class="dmc-skel-line sm"></span></div>
          <div class="adm-loading-bars"><span></span><span></span><span></span><span></span><span></span></div>
        </section>
      </div>
    </div>`;
    return;
  }
  if (!adminSession) {
    $('app').innerHTML = h + `<div class="card" style="max-width:400px;margin:30px auto;text-align:center"><h3>Dashboard Sign-in</h3><p class="hint">${esc(adminError || 'Sign in with your approved account to access the dashboard.')}</p><a class="btn" href="login.html?next=${encodeURIComponent('index.html#admin')}">Sign in</a></div></div>`;
    return;
  }
  if (adminError && !adminDataLoaded) {
    $('app').innerHTML = h + `<div class="card" role="alert" style="max-width:520px;margin:30px auto;text-align:center"><p class="error">${esc(adminError)}</p><button class="btn" onclick="loadAdminData()">Try again</button></div></div>`;
    return;
  }
  if (!adminDataLoaded) {
    loadAdminData();
    return;
  }
  if (presentationModeActive) {
    $('app').innerHTML = renderPresentationMode();
    return;
  }

  const tabs = [
    ['stats', `<i class='bx bx-bar-chart-alt-2'></i> Analytics & Cohorts`],
    ['charts', `<i class='bx bx-pie-chart-alt-2'></i> Statistics & Visual Charts`],
    ['depts_perf', `<i class='bx bx-buildings'></i> Department Matrix`],
    ['feedbacks', `<i class='bx bx-message-square-detail'></i> Feedback Records`],
    ['export', `<i class='bx bx-cloud-download'></i> Export Center`],
    ['depts', `<i class='bx bx-cog'></i> Manage Services`],
    ['audit', `<i class='bx bx-history'></i> Activity Log`]
  ];
  if (adminSession.isAdmin) {
    tabs.push(['users', `<i class='bx bx-user-check'></i> User Management`]);
    tabs.push(['alerts', `<i class='bx bxs-contact'></i> Contacts`]);
  }
  if (!adminSession.isAdmin && (tab === 'users' || tab === 'alerts')) tab = 'stats';
  if (tab === 'alerts' && !alertContactsLoading && !alertContactsLoaded && !alertContactsError) {
    loadAlertContacts();
  }
  if (adminSession.isAdmin && tab === 'users' && !userManagementLoading && !userManagementLoaded && !userManagementError) {
    loadUserManagement();
  }
  if (tab === 'audit' && !auditLoading && !auditLoaded && !auditError) loadAuditEvents();
  $('app').innerHTML = h + `<div class="tabs">${tabs.map(([k, n]) => `<button class="tab ${tab === k ? 'on' : ''}" onclick="tab='${k}';admin()">${n}</button>`).join('')}</div>${adminError ? `<div class="card" role="alert"><p class="error">${esc(adminError)}</p></div>` : ''}${tab === 'stats' ? stats() :
    tab === 'charts' ? chartsUI() :
      tab === 'depts_perf' ? deptsPerfUI() :
        tab === 'feedbacks' ? feedbacksUI() :
          tab === 'export' ? exportUI() :
            tab === 'audit' ? auditUI() :
              tab === 'users' ? userManagementUI() :
                tab === 'alerts' ? alertContactsUI() :
                  deptUI()
    }</div>`;
}

function buildUpdatePhoneModalInnerHtml() {
  if (!editingUserPhone) return '';

  return `
    <div class="pm-modal-header">
      <div class="pm-modal-header-main">
        <div class="pm-modal-badge-icon" aria-hidden="true"><i class='bx bx-phone-call'></i></div>
        <div>
          <span class="pm-modal-eyebrow">InTouch SMS Routing</span>
          <h3 class="pm-modal-title" id="user-phone-dialog-title">Update Phone Number</h3>
          <p class="pm-modal-subtitle">Set the InTouch SMS phone number for <b>${esc(editingUserPhone.name)}</b>. All alert texts will be routed to this number.</p>
        </div>
      </div>
      <button class="dialog-close-btn" type="button" onclick="closeUpdatePhoneModal()" aria-label="Close dialog">&times;</button>
    </div>
    <form onsubmit="handleSaveUserPhone(event)">
      <div class="pm-modal-body">
        <div class="pm-error-banner" id="user-phone-modal-error" role="alert" hidden>
          <i class='bx bx-error-circle'></i>
          <span id="user-phone-modal-error-text"></span>
        </div>
        <div class="pm-field">
          <label class="pm-label" for="user-phone-input">
            <span>Phone Number (InTouch SMS)</span>
            <span class="pm-label-tag"><i class='bx bx-broadcast'></i> All Alert Texts</span>
          </label>
          <div class="pm-input-wrap">
            <i class='bx bx-phone pm-input-icon' aria-hidden="true"></i>
            <input type="tel" id="user-phone-input" name="phone" class="pm-input" value="${esc(editingUserPhone.phone || '')}" placeholder="0788123456 or +250788123456" autocomplete="tel" oninput="const err=$('user-phone-modal-error');if(err)err.hidden=true;">
          </div>
          <p class="pm-hint">Rwanda mobile format (078 / 079 / 072 / 073) or international (+250...). Leave blank to disable SMS alerts for this account.</p>
        </div>
      </div>
      <div class="pm-modal-footer">
        <button type="button" class="adm-btn" onclick="closeUpdatePhoneModal()">Cancel</button>
        <button type="submit" class="adm-btn primary"><i class='bx bx-check-shield'></i> Save Phone Number</button>
      </div>
    </form>`;
}

function renderUserManagementContent() {
  if (userManagementError) {
    return `<section class="card" role="alert"><p class="error">${esc(userManagementError)}</p><button class="btn" onclick="loadUserManagement()">Try again</button></section>`;
  }
  const refresh = `<button class="adm-btn" onclick="loadUserManagement()"><i class='bx bx-refresh'></i> Refresh</button>`;
  const approvedUsers = `<section class="card user-management"><div class="user-management-heading"><div><p class="eyebrow">Approved accounts</p><h3>Active users (${activeUsers.length})</h3></div>${refresh}</div>${activeUsers.length
    ? `<div class="pending-user-list">${activeUsers.map((user) => `<article class="pending-user"><div class="pending-user-details"><h4>${esc(user.name || 'Unnamed user')}</h4><p>@${esc(user.username || '')}</p></div><span class="user-role status-approved approved"><i class='bx bx-check-circle'></i> Active</span></article>`).join('')}</div>`
    : '<p class="hint">There are no approved users to display.</p>'
    }</section>`;
  const directory = `<section class="card user-management"><div class="user-management-heading"><div><p class="eyebrow">Authorized dashboard users</p><h3>Admin directory</h3></div>${refresh}</div>${adminDirectory.length
    ? `<div class="pending-user-list">${adminDirectory.map((user) => `<article class="pending-user"><div class="pending-user-details"><h4>${esc(user.name || 'Unnamed user')}</h4><p>@${esc(user.username || '')}</p></div><span class="user-role ${user.is_supreme_admin ? 'role-supreme' : 'role-admin'}"><i class='bx ${user.is_supreme_admin ? 'bx-crown' : 'bx-shield-quarter'}'></i> ${user.is_supreme_admin ? 'Supreme admin' : 'Admin'}</span></article>`).join('')}</div>`
    : '<p class="hint">There are no administrators to display.</p>'
    }</section>`;
  const hasNativePhoneDialog = Boolean($('user-phone-dialog') && typeof $('user-phone-dialog').showModal === 'function');
  const phoneModalHtml = editingUserPhone && !hasNativePhoneDialog ? `
    <div class="pm-modal-overlay-fallback" onclick="if(event.target===this)closeUpdatePhoneModal()">
      <div class="pm-modal-card">
        ${buildUpdatePhoneModalInnerHtml()}
      </div>
    </div>` : '';

  if (!adminSession.isSupremeAdmin) {
    const accounts = managedUsers.map((user) => {
      const safeId = /^[A-Za-z0-9_-]+$/.test(user.user_id) ? user.user_id : '';
      const phoneDisplay = user.phone
        ? `<span style="font-size:12px;display:inline-flex;align-items:center;gap:4px"><i class='bx bx-phone' style="color:#2563eb"></i> <b>${esc(user.phone)}</b></span>`
        : `<span class="hint" style="font-size:12px;font-style:italic"><i class='bx bx-phone'></i> No phone</span>`;
      const phoneAction = `<button class="adm-btn" id="user-phone-btn-${safeId}" onclick="openUpdatePhoneModal('${safeId}','${esc(user.name || user.username || '')}','${esc(user.phone || '')}')"><i class='bx bx-phone'></i> Update Phone</button>`;
      return `<tr id="user-row-${safeId}">
        <td><b>${esc(user.name || 'Unnamed user')}</b><br><span class="hint">@${esc(user.username || '')}</span></td>
        <td><div>${phoneDisplay}</div></td>
        <td><span class="user-role status-${esc(user.status)} ${esc(user.status)}">${user.status === 'approved' ? `<i class='bx bx-check-circle'></i> ` : user.status === 'pending' ? `<i class='bx bx-time'></i> ` : user.status === 'deactivated' ? `<i class='bx bx-block'></i> ` : ''}${esc(user.status)}</span></td>
        <td>${user.is_supreme_admin ? 'Supreme admin' : user.is_admin ? 'Admin' : 'User'}</td>
        <td>${phoneAction}</td>
      </tr>`;
    }).join('');
    const accountList = `<section class="card user-management"><div class="user-management-heading"><div><p class="eyebrow">Registered accounts</p><h3>All accounts (${managedUsers.length})</h3></div>${refresh}</div>${managedUsers.length
      ? `<div class="admin-user-table-wrap"><table class="admin-user-table"><thead><tr><th>Account</th><th>Phone</th><th>Approval</th><th>Access</th><th>Action</th></tr></thead><tbody>${accounts}</tbody></table></div>`
      : '<p class="hint">There are no accounts to display.</p>'
      }</section>`;
    return phoneModalHtml + approvedUsers + directory + accountList;
  }
  const pendingUsers = managedUsers.filter((u) => u.status === 'pending');
  const pendingSection = `<section class="card user-management"><div class="user-management-heading"><div><p class="eyebrow">Review queue</p><h3>Pending review (${pendingUsers.length})</h3></div>${refresh}</div>${pendingUsers.length
    ? `<div class="pending-user-list">${pendingUsers.map((user) => {
      const safeId = /^[A-Za-z0-9_-]+$/.test(user.user_id) ? user.user_id : '';
      return `<article class="pending-user" id="pending-user-${safeId}"><div class="pending-user-details"><h4>${esc(user.name || 'Unnamed user')}</h4><p>@${esc(user.username || '')}</p></div><div class="user-role-actions">${safeId ? `<button class="adm-btn primary" id="pending-approve-btn-${safeId}" onclick="reviewUser('${safeId}','approved')"><i class='bx bx-check'></i> Approve</button><button class="adm-btn danger" id="pending-decline-btn-${safeId}" onclick="reviewUser('${safeId}','rejected')"><i class='bx bx-x'></i> Decline</button>` : ''}</div></article>`;
    }).join('')}</div>`
    : '<p class="hint">There are no pending accounts awaiting review.</p>'
    }</section>`;
  const rows = managedUsers.map((user) => {
    const safeId = /^[A-Za-z0-9_-]+$/.test(user.user_id) ? user.user_id : '';
    const phoneDisplay = user.phone
      ? `<span style="font-size:12px;display:inline-flex;align-items:center;gap:4px"><i class='bx bx-phone' style="color:#2563eb"></i> <b>${esc(user.phone)}</b></span>`
      : `<span class="hint" style="font-size:12px;font-style:italic"><i class='bx bx-phone'></i> No phone</span>`;
    const phoneAction = `<button class="adm-btn" id="user-phone-btn-${safeId}" onclick="openUpdatePhoneModal('${safeId}','${esc(user.name || user.username || '')}','${esc(user.phone || '')}')"><i class='bx bx-phone'></i> Phone</button>`;
    const adminAction = `<button class="adm-btn" id="user-admin-btn-${safeId}" onclick="setUserRole('${safeId}','admin',${!user.is_admin})">${user.is_admin ? 'Remove admin' : 'Make admin'}</button>`;
    const supremeAction = `<button class="adm-btn" id="user-supreme-btn-${safeId}" onclick="setUserRole('${safeId}','supreme',${!user.is_supreme_admin})">${user.is_supreme_admin ? 'Remove supreme' : 'Make supreme'}</button>`;
    const statusAction = user.status === 'deactivated'
      ? `<button class="adm-btn primary" id="user-status-btn-${safeId}" onclick="setUserStatus('${safeId}','approved')"><i class='bx bx-check-shield'></i> Reactivate</button>`
      : user.status === 'approved' || user.is_admin
        ? `<button class="adm-btn danger" id="user-status-btn-${safeId}" onclick="setUserStatus('${safeId}','deactivated')"><i class='bx bx-block'></i> Deactivate</button>`
        : '';
    const deleteAction = `<button class="adm-btn danger" id="user-del-btn-${safeId}" onclick="deleteUser('${safeId}','${esc(user.username || user.name || '')}')"><i class='bx bx-trash'></i> Delete</button>`;
    const actions = safeId
      ? `<div class="user-role-actions">${phoneAction}${user.user_id !== adminSession.user.id
        ? `${user.status === 'pending'
          ? `<button class="adm-btn primary" id="user-approve-btn-${safeId}" onclick="reviewUser('${safeId}','approved')"><i class='bx bx-check'></i> Approve</button><button class="adm-btn danger" id="user-decline-btn-${safeId}" onclick="reviewUser('${safeId}','rejected')"><i class='bx bx-x'></i> Decline</button>`
          : ''
        }${user.is_supreme_admin ? supremeAction + adminAction : adminAction + supremeAction}${statusAction}${deleteAction}`
        : '<span class="badge-current-user"><i class=\'bx bx-shield-quarter\'></i> Current account</span>'
      }</div>`
      : '';
    return `<tr id="user-row-${safeId}">
      <td><b>${esc(user.name || 'Unnamed user')}</b><br><span class="hint">@${esc(user.username || '')}</span></td>
      <td><div>${phoneDisplay}</div></td>
      <td><span class="user-role status-${esc(user.status)} ${esc(user.status)} ${user.status === 'deactivated' ? 'danger' : ''}">${user.status === 'approved' ? `<i class='bx bx-check-circle'></i> ` : user.status === 'pending' ? `<i class='bx bx-time'></i> ` : user.status === 'deactivated' ? `<i class='bx bx-block'></i> ` : ''}${esc(user.status)}</span></td>
      <td>${user.is_supreme_admin ? 'Supreme admin' : user.is_admin ? 'Admin' : 'User'}</td>
      <td>${actions}</td>
    </tr>`;
  }).join('');
  const accounts = `<section class="card user-management"><div class="user-management-heading"><div><p class="eyebrow">Supreme admin controls</p><h3>Accounts & permissions</h3></div>${refresh}</div><p class="hint">Grant dashboard access and manage the supreme-admin role. At least one supreme admin must remain.</p>${managedUsers.length
    ? `<div class="admin-user-table-wrap"><table class="admin-user-table"><thead><tr><th>Account</th><th>Phone</th><th>Approval</th><th>Access</th><th>Actions</th></tr></thead><tbody>${rows}</tbody></table></div>`
    : '<p class="hint">There are no accounts to display.</p>'
    }</section>`;
  return phoneModalHtml + pendingSection + approvedUsers + directory + accounts;
}

function userManagementUI() {
  if (userManagementLoading) {
    return `<section class="card user-management-loading" id="user-management-view" role="status" aria-live="polite">
      <div class="um-loading-header">
        <div class="um-loading-title">
          <span class="um-pulse-dot"></span>
          <h4>Synchronizing User Management</h4>
        </div>
        <span class="um-progress-pct">${userManagementProgressPct}%</span>
      </div>
      <div class="um-progress-bar-wrap" role="progressbar" aria-valuenow="${userManagementProgressPct}" aria-valuemin="0" aria-valuemax="100">
        <div class="um-progress-bar-fill" style="width: ${userManagementProgressPct}%;"></div>
      </div>
      <div class="um-loading-steps">
        <div class="um-loading-step ${userManagementStep > 1 ? 'completed' : userManagementStep === 1 ? 'active' : ''}">
          <div class="um-step-icon">${userManagementStep > 1 ? `<i class='bx bx-check'></i>` : `<i class='bx bx-shield-quarter ${userManagementStep === 1 ? 'bx-spin' : ''}'></i>`}</div>
          <div class="um-step-text">
            <strong>Admin Directory</strong>
            <span>Authorized administrators & supreme access</span>
          </div>
        </div>
        <div class="um-loading-step ${userManagementStep > 2 ? 'completed' : userManagementStep === 2 ? 'active' : ''}">
          <div class="um-step-icon">${userManagementStep > 2 ? `<i class='bx bx-check'></i>` : `<i class='bx bx-user-check ${userManagementStep === 2 ? 'bx-spin' : ''}'></i>`}</div>
          <div class="um-step-text">
            <strong>Active Accounts</strong>
            <span>Verified user roster & approval status</span>
          </div>
        </div>
        <div class="um-loading-step ${userManagementStep >= 3 && userManagementProgressPct >= 95 ? 'completed' : userManagementStep >= 3 ? 'active' : ''}">
          <div class="um-step-icon">${userManagementProgressPct >= 95 ? `<i class='bx bx-check'></i>` : `<i class='bx bx-slider-alt ${userManagementStep >= 3 ? 'bx-spin' : ''}'></i>`}</div>
          <div class="um-step-text">
            <strong>Roles & Permissions</strong>
            <span>Access control matrix & review queue</span>
          </div>
        </div>
      </div>
      <p class="um-status-note"><i class='bx bx-loader-alt bx-spin'></i> ${esc(userManagementStatusText)}</p>
    </section>`;
  }
  return `<div id="user-management-view" class="user-management-view">${renderUserManagementContent()}</div>`;
}

function updateUserManagementUI() {
  const container = $('user-management-view');
  if (container && typeof container.querySelector === 'function') {
    container.innerHTML = renderUserManagementContent();
  } else {
    admin();
  }
}

function formatAuditSummary(event) {
  if (!event || typeof event.summary !== 'string') return '';
  let summary = event.summary;

  const memUser = (Array.isArray(managedUsers) ? managedUsers.find((u) => u.user_id === event.target_id) : null)
    || (Array.isArray(activeUsers) ? activeUsers.find((u) => u.user_id === event.target_id) : null)
    || (Array.isArray(adminDirectory) ? adminDirectory.find((u) => u.user_id === event.target_id) : null);

  const targetName = (event.target_name || event.metadata?.name || memUser?.name || '').trim();
  const targetUsername = (event.target_username || event.metadata?.username || memUser?.username || '').trim();
  const displayName = targetName || (targetUsername ? `@${targetUsername}` : '');

  if (displayName && event.target_id && summary.includes(event.target_id)) {
    summary = summary.split(event.target_id).join(displayName);
  }

  const knownUsers = [
    ...(Array.isArray(managedUsers) ? managedUsers : []),
    ...(Array.isArray(activeUsers) ? activeUsers : []),
    ...(Array.isArray(adminDirectory) ? adminDirectory : [])
  ];
  for (const u of knownUsers) {
    if (u && u.user_id && summary.includes(u.user_id)) {
      const uDisplayName = (u.name || (u.username ? `@${u.username}` : '') || '').trim();
      if (uDisplayName) {
        summary = summary.split(u.user_id).join(uDisplayName);
      }
    }
  }

  return summary;
}

function auditUI() {
  if (auditLoading) {
    return `<section class="card" role="status" aria-live="polite">
      <p class="hint" style="margin:0 0 12px">Loading the activity log…</p>
      <div class="dmc-skeleton-wrap" aria-hidden="true">
        <div class="dmc-skel-card"><span class="dmc-skel-line md"></span><span class="dmc-skel-line sm"></span></div>
        <div class="dmc-skel-card"><span class="dmc-skel-line md"></span><span class="dmc-skel-line sm"></span></div>
        <div class="dmc-skel-card"><span class="dmc-skel-line md"></span><span class="dmc-skel-line sm"></span></div>
      </div>
    </section>`;
  }
  if (auditError) {
    return `<section class="card" role="alert"><p class="error">${esc(auditError)}</p><button class="adm-btn" onclick="loadAuditEvents()">Try again</button></section>`;
  }
  const rows = auditEntries.map((event) => {
    const occurredAt = new Date(event.created_at);
    const time = Number.isNaN(occurredAt.getTime()) ? 'Unknown time' : occurredAt.toLocaleString();
    return `<tr>
      <td><time datetime="${esc(event.created_at)}">${esc(time)}</time></td>
      <td>${esc(event.actor || 'Unknown')}</td>
      <td><span class="audit-action">${esc(event.action.replaceAll('.', ' '))}</span></td>
      <td>${esc(formatAuditSummary(event))}</td>
    </tr>`;
  }).join('');
  return `<section class="card audit-card">
    <div class="user-management-heading">
      <div><p class="eyebrow">Application history</p><h3>Activity Log</h3>
        <p class="hint">Latest ${auditEntries.length} recorded events. New activity refreshes automatically while this tab is open.</p>
      </div>
      <button class="adm-btn" onclick="loadAuditEvents()">Refresh</button>
    </div>
    ${auditEntries.length
      ? `<div class="admin-user-table-wrap"><table class="admin-user-table audit-table">
          <thead><tr><th>Time</th><th>Account</th><th>Action</th><th>Details</th></tr></thead>
          <tbody>${rows}</tbody>
        </table></div>`
      : '<p class="hint">No activity has been recorded yet.</p>'}
  </section>`;
}

async function loadAuditEvents(showLoading = true, isBackground = false) {
  if (auditRefreshInProgress) return;
  auditRefreshInProgress = true;
  let auditChanged = false;
  if (showLoading) {
    auditLoading = true;
    auditError = '';
    admin();
  }
  try {
    const updatedEntries = await apiRequest('/api/admin/audit', 'GET', undefined, isBackground ? { background: true } : {});
    auditChanged = JSON.stringify(auditEntries) !== JSON.stringify(updatedEntries);
    auditEntries = updatedEntries;
    auditLoaded = true;
    auditError = '';
  } catch (error) {
    console.error('Could not load the activity log:', error);
    if (showLoading) auditError = 'The activity log could not be loaded. Please try again.';
  } finally {
    auditRefreshInProgress = false;
    if (showLoading) {
      auditLoading = false;
      admin();
    } else if (tab === 'audit' && auditChanged) {
      admin();
    }
  }
}

let userManagementStep = 1;
let userManagementProgressPct = 25;
let userManagementStatusText = 'Connecting to admin directory…';

async function loadUserManagement(silent = false) {
  if (!adminSession?.isAdmin) return;
  if (!silent) {
    userManagementLoading = true;
    userManagementError = '';
    userManagementStep = 1;
    userManagementProgressPct = 20;
    userManagementStatusText = 'Connecting to admin directory…';
    admin();
  }
  try {
    const dirPromise = apiRequest('/api/admin/directory').then((res) => {
      if (!silent) {
        userManagementStep = Math.max(userManagementStep, 2);
        userManagementProgressPct = Math.max(userManagementProgressPct, 55);
        userManagementStatusText = 'Fetching active accounts & approval roster…';
        admin();
      }
      return res;
    });

    const activePromise = apiRequest('/api/admin/active-users').then((res) => {
      if (!silent) {
        userManagementStep = Math.max(userManagementStep, 3);
        userManagementProgressPct = Math.max(userManagementProgressPct, 85);
        userManagementStatusText = 'Compiling security roles & permissions matrix…';
        admin();
      }
      return res;
    });

    const usersPromise = adminSession.isAdmin
      ? apiRequest('/api/admin/users').then((res) => {
        if (!silent) {
          userManagementProgressPct = 95;
          userManagementStatusText = 'Finalizing user accounts…';
        }
        return res;
      })
      : Promise.resolve({ users: [] });

    const [directory, approved, users] = await Promise.all([dirPromise, activePromise, usersPromise]);
    adminDirectory = directory.admins || [];
    activeUsers = approved.users || [];
    managedUsers = users?.users || [];
    userManagementProgressPct = 100;
    userManagementStatusText = 'Ready';
    userManagementLoaded = true;
  } catch (error) {
    console.error('Could not load account management data:', error);
    userManagementError = 'Account management data could not be loaded. Check admin access and database setup.';
  } finally {
    if (!silent) {
      userManagementLoading = false;
      admin();
    }
  }
}

async function reviewUser(userId, status) {
  if (status === 'rejected') {
    const ok = await showActionDialog({
      icon: 'bx-user-x',
      tone: 'danger',
      badge: 'Account Review',
      title: 'Decline Account Request?',
      description: 'This pending account request will be declined and will not receive dashboard access.',
      confirmLabel: 'Decline request',
      confirmIcon: 'bx-x'
    });
    if (!ok) return;
  }
  const approveBtn = $(`pending-approve-btn-${userId}`) || $(`user-approve-btn-${userId}`);
  const declineBtn = $(`pending-decline-btn-${userId}`) || $(`user-decline-btn-${userId}`);
  const pendingCard = $(`pending-user-${userId}`);
  const userRow = $(`user-row-${userId}`);

  if (status === 'approved') {
    if (approveBtn) {
      approveBtn.disabled = true;
      approveBtn.innerHTML = "<i class='bx bx-loader-alt bx-spin'></i> Approving…";
    }
    if (declineBtn) declineBtn.disabled = true;
  } else {
    if (declineBtn) {
      declineBtn.disabled = true;
      declineBtn.innerHTML = "<i class='bx bx-loader-alt bx-spin'></i> Declining…";
    }
    if (approveBtn) approveBtn.disabled = true;
  }

  if (pendingCard && typeof pendingCard.classList?.add === 'function') {
    pendingCard.classList.add('is-updating');
  }
  if (userRow && typeof userRow.classList?.add === 'function') {
    userRow.classList.add('is-updating');
  }

  try {
    await apiRequest(`/api/admin/users/${encodeURIComponent(userId)}/approval`, 'PATCH', { status });
    const target = managedUsers.find((u) => u.user_id === userId);
    if (target) {
      target.status = status;
      if (status === 'approved') {
        if (!activeUsers.some((u) => u.user_id === userId)) {
          activeUsers.push({
            user_id: target.user_id,
            name: target.name,
            username: target.username,
            status: 'approved'
          });
        }
      } else if (status === 'rejected') {
        activeUsers = activeUsers.filter((u) => u.user_id !== userId);
      }
    }
    updateUserManagementUI();
    uiCraft()?.pulseConfirm(null, {
      tone: status === 'approved' ? 'success' : 'danger',
      message: status === 'approved' ? 'Account approved' : 'Account request declined'
    });
    uiCraft()?.highlightUpdated(`#user-row-${userId}`);
    alertContactsLoaded = false;
    loadUserManagement(true).then(() => {
      updateUserManagementUI();
    }).catch(() => { });
  } catch (error) {
    console.error('Could not review account request:', error);
    if (pendingCard && typeof pendingCard.classList?.remove === 'function') {
      pendingCard.classList.remove('is-updating');
    }
    if (userRow && typeof userRow.classList?.remove === 'function') {
      userRow.classList.remove('is-updating');
    }
    if (approveBtn) {
      approveBtn.disabled = false;
      approveBtn.innerHTML = "<i class='bx bx-check'></i> Approve";
    }
    if (declineBtn) {
      declineBtn.disabled = false;
      declineBtn.innerHTML = "<i class='bx bx-x'></i> Decline";
    }
    await showNoticeDialog({
      icon: 'bx-error-circle',
      tone: 'danger',
      badge: 'Review Failed',
      title: 'Could Not Update Account',
      description: 'The account request could not be updated. Please try again.'
    });
  }
}

async function setUserStatus(userId, status) {
  const isDeactivate = status === 'deactivated';
  const ok = await showActionDialog(isDeactivate
    ? {
      icon: 'bx-block',
      tone: 'danger',
      badge: 'Account Access',
      title: 'Deactivate User Account?',
      description: 'Are you sure you want to deactivate this account? The user will immediately lose dashboard access.',
      confirmLabel: 'Deactivate account',
      confirmIcon: 'bx-block'
    }
    : {
      icon: 'bx-check-shield',
      tone: 'success',
      badge: 'Account Access',
      title: 'Reactivate User Account?',
      description: 'Reactivate this account and restore dashboard access?',
      confirmLabel: 'Reactivate account',
      confirmIcon: 'bx-check-shield'
    });
  if (!ok) return;

  const btn = $(`user-status-btn-${userId}`);
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = `<i class='bx bx-loader-alt bx-spin'></i> ${isDeactivate ? 'Deactivating…' : 'Reactivating…'}`;
  }

  try {
    await apiRequest(`/api/admin/users/${encodeURIComponent(userId)}/status`, 'PATCH', { status });
    const target = managedUsers.find((u) => u.user_id === userId);
    if (target) {
      target.status = status;
      if (status === 'deactivated') {
        activeUsers = activeUsers.filter((u) => u.user_id !== userId);
      } else if (status === 'approved' && !activeUsers.some((u) => u.user_id === userId)) {
        activeUsers.push({
          user_id: target.user_id,
          name: target.name,
          username: target.username,
          status: 'approved'
        });
      }
    }
    updateUserManagementUI();
    uiCraft()?.pulseConfirm(null, {
      tone: status === 'deactivated' ? 'danger' : 'success',
      message: status === 'deactivated' ? 'Account deactivated' : 'Account reactivated'
    });
    uiCraft()?.highlightUpdated(`#user-row-${userId}`);
    alertContactsLoaded = false;
    loadUserManagement(true).then(() => {
      updateUserManagementUI();
    }).catch(() => { });
  } catch (error) {
    console.error(`Could not set status to ${status}:`, error);
    userManagementError = error.details?.error === 'last_admin_cannot_be_removed'
      ? 'The last admin cannot be deactivated.'
      : error.details?.error === 'supreme_admin_must_be_demoted_first'
        ? 'Remove the supreme-admin role before deactivating this account.'
        : error.details?.error === 'cannot_deactivate_own_account'
          ? 'You cannot deactivate your own account.'
          : 'The account status could not be updated. Refresh and try again.';
    updateUserManagementUI();
  }
}

async function setUserRole(userId, role, enabled) {
  const targetUser = managedUsers.find((u) => u.user_id === userId);
  const action = enabled ? 'grant' : 'remove';
  if (!enabled) {
    const roleLabel = role === 'supreme' ? 'supreme-admin' : 'administrator';
    const ok = await showActionDialog({
      icon: 'bx-shield-x',
      tone: 'warning',
      badge: 'Role Permission',
      title: `Remove ${role === 'supreme' ? 'Supreme Admin' : 'Admin'} Role?`,
      description: `Are you sure you want to remove this ${roleLabel} role from ${targetUser?.name || targetUser?.username || 'this account'}?`,
      confirmLabel: 'Remove role',
      confirmIcon: 'bx-shield-x'
    });
    if (!ok) return;
  }

  const btn = $(`user-${role}-btn-${userId}`);
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = "<i class='bx bx-loader-alt bx-spin'></i> Updating…";
  }

  try {
    if (role === 'supreme' && enabled && targetUser && !targetUser.is_admin) {
      await apiRequest(`/api/admin/users/${encodeURIComponent(userId)}/admin`, 'PATCH', { enabled: true });
      if (targetUser) targetUser.is_admin = true;
    }
    await apiRequest(`/api/admin/users/${encodeURIComponent(userId)}/${role}`, 'PATCH', { enabled });
    if (targetUser) {
      if (role === 'admin') targetUser.is_admin = enabled;
      if (role === 'supreme') targetUser.is_supreme_admin = enabled;
    }
    updateUserManagementUI();
    uiCraft()?.pulseConfirm(null, {
      tone: enabled ? 'success' : 'info',
      message: `${role === 'supreme' ? 'Supreme Admin' : 'Admin'} role ${enabled ? 'granted' : 'removed'}`
    });
    uiCraft()?.highlightUpdated(`#user-row-${userId}`);
    alertContactsLoaded = false;
    loadUserManagement(true).then(() => {
      updateUserManagementUI();
    }).catch(() => { });
  } catch (error) {
    console.error(`Could not ${action} the ${role} role:`, error);
    userManagementError = error.details?.error === 'last_supreme_admin_cannot_be_removed'
      ? 'The last supreme admin cannot be removed.'
      : error.details?.error === 'last_admin_cannot_be_removed'
        ? 'The last admin cannot be removed.'
        : error.details?.error === 'supreme_admin_must_be_demoted_first'
          ? 'Remove the supreme-admin role before removing this admin.'
          : error.details?.error === 'supreme_admin_must_be_an_admin'
            ? 'The account must be an administrator before becoming a supreme admin.'
            : 'The account role could not be updated. Refresh and try again.';
    updateUserManagementUI();
  }
}

let pendingDeleteUserId = null;
let pendingDeleteUsername = '';

async function deleteUser(userId, username) {
  const dialog = $('user-delete-dialog');
  if (dialog && typeof dialog.showModal === 'function') {
    pendingDeleteUserId = userId;
    pendingDeleteUsername = username;
    const desc = $('user-delete-description');
    if (desc) desc.textContent = `Are you sure you want to permanently delete the account @${username || userId}? This action cannot be undone.`;
    dialog.showModal();
    return;
  }
  const label = username ? `@${username}` : 'this user';
  const ok = await showActionDialog({
    icon: 'bx-user-x',
    tone: 'danger',
    badge: 'Delete Account',
    title: 'Delete User Account?',
    description: `Are you sure you want to permanently delete the account ${label}? This cannot be undone.`,
    confirmLabel: 'Delete account',
    confirmIcon: 'bx-trash'
  });
  if (!ok) return;
  await executeDeleteUser(userId);
}

async function confirmUserDelete() {
  const dialog = $('user-delete-dialog');
  const confirmBtn = $('user-delete-confirm');
  const cancelBtn = $('user-delete-cancel');
  const origBtnText = confirmBtn?.innerHTML;

  const id = pendingDeleteUserId;
  if (!id) {
    if (dialog && typeof dialog.close === 'function') dialog.close();
    return;
  }

  if (confirmBtn) {
    confirmBtn.disabled = true;
    confirmBtn.innerHTML = "<i class='bx bx-loader-alt bx-spin'></i> Deleting…";
  }
  if (cancelBtn) cancelBtn.disabled = true;

  try {
    await executeDeleteUser(id);
    pendingDeleteUserId = null;
    uiCraft()?.pulseConfirm(confirmBtn, { tone: 'danger', message: 'User account deleted' });
    if (dialog && typeof dialog.close === 'function') dialog.close();
  } finally {
    if (confirmBtn) {
      confirmBtn.disabled = false;
      if (origBtnText) confirmBtn.innerHTML = origBtnText;
    }
    if (cancelBtn) cancelBtn.disabled = false;
  }
}

function cancelUserDelete() {
  const dialog = $('user-delete-dialog');
  if (dialog && typeof dialog.close === 'function') dialog.close();
  pendingDeleteUserId = null;
}

async function executeDeleteUser(userId) {
  const userRow = $(`user-row-${userId}`);
  const delBtn = $(`user-del-btn-${userId}`);
  if (delBtn) {
    delBtn.disabled = true;
    delBtn.innerHTML = "<i class='bx bx-loader-alt bx-spin'></i> Deleting…";
  }
  if (userRow && typeof userRow.classList?.add === 'function') {
    userRow.classList.add('is-deleting');
  }

  try {
    await apiRequest(`/api/admin/users/${encodeURIComponent(userId)}`, 'DELETE');
    managedUsers = managedUsers.filter((u) => u.user_id !== userId);
    activeUsers = activeUsers.filter((u) => u.user_id !== userId);
    adminDirectory = adminDirectory.filter((u) => u.user_id !== userId);

    alertContactsLoaded = false;
    if (userRow && typeof userRow.classList?.add === 'function') {
      userRow.classList.remove('is-deleting');
      userRow.classList.add('is-deleted');
      setTimeout(() => {
        updateUserManagementUI();
      }, 240);
    } else {
      updateUserManagementUI();
    }

    loadUserManagement(true).then(() => {
      updateUserManagementUI();
    }).catch(() => { });
  } catch (error) {
    console.error('Could not delete account:', error);
    if (userRow && typeof userRow.classList?.remove === 'function') {
      userRow.classList.remove('is-deleting');
    }
    if (delBtn) {
      delBtn.disabled = false;
      delBtn.innerHTML = "<i class='bx bx-trash'></i> Delete";
    }
    const msg = error.details?.error === 'cannot_delete_own_account'
      ? 'You cannot delete your own account.'
      : error.details?.error === 'last_admin_cannot_be_removed'
        ? 'The last administrator account cannot be deleted.'
        : error.details?.error === 'last_supreme_admin_cannot_be_removed'
          ? 'The last supreme administrator cannot be deleted.'
          : error.details?.error === 'supreme_admin_must_be_demoted_first'
            ? 'Remove the supreme-admin role before deleting this account.'
            : 'The account could not be deleted. Refresh and try again.';
    await showNoticeDialog({
      icon: 'bx-error-circle',
      tone: 'danger',
      badge: 'Delete Blocked',
      title: 'Could Not Delete Account',
      description: msg
    });
  }
}

function openUpdatePhoneModal(userId, name, currentPhone) {
  editingUserPhone = {
    userId,
    name: name || 'User',
    phone: currentPhone || ''
  };
  const dialog = $('user-phone-dialog');
  if (dialog && typeof dialog.showModal === 'function') {
    dialog.innerHTML = buildUpdatePhoneModalInnerHtml();
    if (!dialog.open) dialog.showModal();
    const input = $('user-phone-input');
    if (input && typeof input.focus === 'function') {
      setTimeout(() => input.focus(), 30);
    }
    return;
  }
  updateUserManagementUI();
}

function closeUpdatePhoneModal() {
  editingUserPhone = null;
  const dialog = $('user-phone-dialog');
  if (dialog && typeof dialog.close === 'function') {
    if (dialog.open) dialog.close();
    dialog.innerHTML = '';
    return;
  }
  updateUserManagementUI();
}

async function handleSaveUserPhone(event) {
  event.preventDefault();
  if (!editingUserPhone) return;
  const form = event.target;
  const rawPhone = (form.phone?.value || '').trim();

  const showInlinePhoneError = (msg) => {
    const errBanner = $('user-phone-modal-error');
    const errText = $('user-phone-modal-error-text');
    if (errBanner && errText) {
      errText.textContent = msg;
      errBanner.hidden = false;
    } else {
      showNoticeDialog({
        icon: 'bx-error-circle',
        tone: 'warning',
        badge: 'Invalid Phone Format',
        title: 'Check Phone Number',
        description: msg
      });
    }
  };

  let cleanPhone = rawPhone.replace(/[\s\-\(\)\.]/g, '');
  if (cleanPhone) {
    if (cleanPhone.startsWith('07') && cleanPhone.length === 10) {
      cleanPhone = '+250' + cleanPhone.slice(1);
    } else if (cleanPhone.startsWith('2507') && cleanPhone.length === 12) {
      cleanPhone = '+' + cleanPhone;
    } else if (cleanPhone.startsWith('7') && cleanPhone.length === 9) {
      cleanPhone = '+250' + cleanPhone;
    } else if (!/^\+[1-9]\d{7,14}$/.test(cleanPhone)) {
      showInlinePhoneError('Phone number must be a valid Rwanda mobile (e.g. 0788123456) or international (+250...).');
      return;
    }
  }

  const userId = editingUserPhone.userId;
  const submitBtn = typeof form.querySelector === 'function' ? form.querySelector('button[type="submit"]') : null;
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.innerHTML = "<i class='bx bx-loader-alt bx-spin'></i> Saving…";
  }

  try {
    await apiRequest(`/api/admin/users/${encodeURIComponent(userId)}/phone`, 'PATCH', {
      phone: cleanPhone || ''
    });

    const updateTarget = (u) => {
      if (u.user_id === userId) {
        u.phone = cleanPhone || '';
      }
    };
    managedUsers.forEach(updateTarget);
    activeUsers.forEach(updateTarget);
    adminDirectory.forEach(updateTarget);

    const userName = editingUserPhone?.name || 'user';
    uiCraft()?.pulseConfirm(submitBtn, { tone: 'success', message: `Phone updated for ${userName}` });
    closeUpdatePhoneModal();
    updateUserManagementUI();
    uiCraft()?.highlightUpdated(`#user-row-${userId}`);
    alertContactsLoaded = false;
    if (typeof loadAlertContacts === 'function') {
      loadAlertContacts();
    }

    const detailsHtml = `<div class="action-summary-card">
      <div class="action-summary-row">
        <span class="action-summary-label"><i class='bx bx-user'></i> Staff Member</span>
        <span class="action-summary-val">${esc(userName)}</span>
      </div>
      <div class="action-summary-row">
        <span class="action-summary-label"><i class='bx bx-phone'></i> InTouch SMS Number</span>
        <span class="action-summary-val">${cleanPhone ? `<span style="color:#2563eb">${esc(cleanPhone)}</span>` : '<span class="hint">Disabled (No phone)</span>'}</span>
      </div>
    </div>`;

    await showNoticeDialog({
      icon: 'bx-check-shield',
      tone: 'success',
      badge: 'Phone Updated',
      title: cleanPhone ? 'Phone Number Saved' : 'Phone Number Removed',
      description: cleanPhone
        ? `All urgent patient feedback alerts will now be sent to ${userName} at ${cleanPhone} via InTouch SMS.`
        : `SMS alerts have been disabled for ${userName}.`,
      detailsHtml,
      buttonLabel: 'Done',
      buttonIcon: 'bx-check'
    });
  } catch (err) {
    console.error('Failed to update phone number:', err);
    showInlinePhoneError('Failed to update phone number: ' + (err.message || 'Error occurred'));
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.innerHTML = "<i class='bx bx-check-shield'></i> Save Phone Number";
    }
  }
}

async function signOutAdmin() {
  if (adminSigningOut) return;
  adminSigningOut = true;
  admin();
  try {
    if (typeof window !== 'undefined' && window.DMC_SESSION_SYNC) {
      window.DMC_SESSION_SYNC.broadcast('SESSION_LOGOUT');
    }
    await apiRequest('/api/auth/sign-out', 'POST', {});
    stopDashboardFeedbackRefresh();
    adminSession = null;
    tab = 'stats';
    feedbackResponses = [];
    adminDataLoaded = false;
    adminError = '';
    adminSigningOut = false;
    location.assign('login.html');
  } catch (error) {
    adminSigningOut = false;
    console.error('Admin sign-out failed:', error);
    adminError = 'Sign-out failed. Please try again.';
    admin();
  }
}

function feedbacksUI() {
  const allR = feedbackResponses;
  if (!allR.length) return `<div class="card"><p class="hint">No feedbacks submitted yet. New submissions appear automatically.</p></div>`;

  const dateFiltered = getFilteredResponses();
  let R = cohortFilter === 'new' ? dateFiltered.filter((r) => r.a?.cat === 0) : cohortFilter === 'returning' ? dateFiltered.filter((r) => r.a?.cat === 1) : dateFiltered;

  if (feedbackServiceFilter !== 'all') {
    R = R.filter((r) => r.dn === feedbackServiceFilter);
  }

  if (feedbackRatingFilter === 'sat') {
    R = R.filter((r) => r.a?.q8 != null && (5 - r.a.q8) >= 4);
  } else if (feedbackRatingFilter === 'neu') {
    R = R.filter((r) => r.a?.q8 != null && (5 - r.a.q8) === 3);
  } else if (feedbackRatingFilter === 'diss') {
    R = R.filter((r) => r.a?.q8 != null && (5 - r.a.q8) <= 2);
  }

  if (feedbackUrgentFilter === 'urgent') {
    R = R.filter((r) => r.urgent === true);
  }

  if (feedbackSentimentFilter !== 'all') {
    R = R.filter((r) => r.sentiment === feedbackSentimentFilter);
  }

  if (feedbackLanguageFilter !== 'all') {
    R = R.filter((r) => (r.detectedLang || r.l) === feedbackLanguageFilter);
  }

  if (feedbackAlertFilter === 'flagged') {
    R = R.filter((r) => {
      const alerts = feedbackAlerts.filter((a) => a.feedback_id === r.id);
      return alerts.length > 0 || r.urgent;
    });
  } else if (feedbackAlertFilter === 'unacknowledged') {
    R = R.filter((r) => {
      const alerts = feedbackAlerts.filter((a) => a.feedback_id === r.id);
      return alerts.some((a) => !a.acknowledged_at && a.status !== 'failed');
    });
  } else if (feedbackAlertFilter === 'failed') {
    R = R.filter((r) => {
      const alerts = feedbackAlerts.filter((a) => a.feedback_id === r.id);
      return alerts.some((a) => a.status === 'failed');
    });
  }

  if (feedbackFollowUpFilter === 'with_phone') {
    R = R.filter((r) => Boolean(r.patientPhone || r.patientFollowUpOptIn));
  } else if (feedbackFollowUpFilter === 'pending') {
    R = R.filter((r) => r.followUpStatus === 'pending' || (Boolean(r.patientPhone) && r.followUpStatus === 'none'));
  } else if (feedbackFollowUpFilter === 'discussed') {
    R = R.filter((r) => r.followUpStatus === 'discussed');
  } else if (feedbackFollowUpFilter === 'sent') {
    R = R.filter((r) => r.followUpStatus === 'sent');
  }

  if (feedbackSearchQuery.trim()) {
    const q = feedbackSearchQuery.trim().toLowerCase();
    R = R.filter((r) => {
      const matchDept = (r.dn || '').toLowerCase().includes(q);
      const matchQ9 = (r.a?.q9 || '').toLowerCase().includes(q);
      const matchQ10 = (r.a?.q10 || '').toLowerCase().includes(q);
      const matchId = (r.id || '').toLowerCase().includes(q);
      const matchLang = (r.l || '').toLowerCase().includes(q);
      const matchReason = (r.reason || '').toLowerCase().includes(q);
      const matchAssignee = (r.assignedToName || '').toLowerCase().includes(q);
      const matchNotes = (r.committeeNotes || '').toLowerCase().includes(q);
      const matchBrief = (r.aiBrief || '').toLowerCase().includes(q);
      return matchDept || matchQ9 || matchQ10 || matchId || matchLang || matchReason || matchAssignee || matchNotes || matchBrief;
    });
  }

  const totalItems = R.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / FEEDBACK_PAGE_SIZE));
  if (feedbackPage > totalPages) feedbackPage = totalPages;
  if (feedbackPage < 1) feedbackPage = 1;
  const startIndex = (feedbackPage - 1) * FEEDBACK_PAGE_SIZE;
  const pageItems = R.slice().reverse().slice(startIndex, startIndex + FEEDBACK_PAGE_SIZE);

  const uniqueDepts = Array.from(new Set(allR.map((r) => r.dn).filter(Boolean))).sort();
  const deptOptions = `<option value="all"${feedbackServiceFilter === 'all' ? ' selected' : ''}>All Visited Services</option>` +
    uniqueDepts.map((d) => `<option value="${esc(d)}"${feedbackServiceFilter === d ? ' selected' : ''}>${esc(d)}</option>`).join('');

  const startDisplay = totalItems === 0 ? 0 : startIndex + 1;
  const endDisplay = Math.min(totalItems, startIndex + FEEDBACK_PAGE_SIZE);
  const paginationHtml = totalItems > FEEDBACK_PAGE_SIZE ? `
    <div class="fb-pagination">
      <span class="fb-pagination-info">Showing <b>${startDisplay}–${endDisplay}</b> of <b>${totalItems}</b> submissions</span>
      <div class="fb-pagination-btns">
        <button class="pg-btn" ${feedbackPage <= 1 ? 'disabled' : ''} onclick="feedbackPage--;admin()"><i class='bx bx-chevron-left'></i> Prev</button>
        <span style="font-size:12.5px;font-weight:600;padding:0 6px">Page ${feedbackPage} of ${totalPages}</span>
        <button class="pg-btn" ${feedbackPage >= totalPages ? 'disabled' : ''} onclick="feedbackPage++;admin()">Next <i class='bx bx-chevron-right'></i></button>
      </div>
    </div>` : '';

  const dateBarHtml = renderDateFilterBar('Feedback Records');
  const urgentCount = dateFiltered.filter((r) => r.urgent).length;
  const flaggedCount = dateFiltered.filter((r) => feedbackAlerts.some((a) => a.feedback_id === r.id) || r.urgent).length;
  const unackCount = dateFiltered.filter((r) => feedbackAlerts.some((a) => a.feedback_id === r.id && !a.acknowledged_at && a.status !== 'failed')).length;
  const failedCount = dateFiltered.filter((r) => feedbackAlerts.some((a) => a.feedback_id === r.id && a.status === 'failed')).length;
  const followUpPhoneCount = dateFiltered.filter((r) => Boolean(r.patientPhone || r.patientFollowUpOptIn)).length;
  const followUpPendingCount = dateFiltered.filter((r) => r.followUpStatus === 'pending' || (Boolean(r.patientPhone) && r.followUpStatus === 'none')).length;
  const followUpDiscussedCount = dateFiltered.filter((r) => r.followUpStatus === 'discussed').length;
  const followUpSentCount = dateFiltered.filter((r) => r.followUpStatus === 'sent').length;

  const controlsHtml = `
    <div class="fb-controls-bar">
      <div class="fb-search-wrap">
        <i class='bx bx-search'></i>
        <input type="search" placeholder="Search comments, service, assignee, or submission ID…" value="${esc(feedbackSearchQuery)}" oninput="feedbackSearchQuery=this.value;feedbackPage=1;admin()">
      </div>
      <select class="fb-select" onchange="feedbackServiceFilter=this.value;feedbackPage=1;admin()" aria-label="Filter by department">
        ${deptOptions}
      </select>
      <select class="fb-select" onchange="feedbackSentimentFilter=this.value;feedbackPage=1;admin()" aria-label="Filter by sentiment">
        <option value="all"${feedbackSentimentFilter === 'all' ? ' selected' : ''}>All Sentiments</option>
        <option value="positive"${feedbackSentimentFilter === 'positive' ? ' selected' : ''}>Positive 😊</option>
        <option value="neutral"${feedbackSentimentFilter === 'neutral' ? ' selected' : ''}>Neutral 😐</option>
        <option value="negative"${feedbackSentimentFilter === 'negative' ? ' selected' : ''}>Negative 🙁</option>
      </select>
      <select class="fb-select" onchange="feedbackLanguageFilter=this.value;feedbackPage=1;admin()" aria-label="Filter by language">
        <option value="all"${feedbackLanguageFilter === 'all' ? ' selected' : ''}>All Languages</option>
        <option value="en"${feedbackLanguageFilter === 'en' ? ' selected' : ''}>English (EN)</option>
        <option value="fr"${feedbackLanguageFilter === 'fr' ? ' selected' : ''}>Français (FR)</option>
        <option value="rw"${feedbackLanguageFilter === 'rw' ? ' selected' : ''}>Kinyarwanda (RW)</option>
        <option value="other"${feedbackLanguageFilter === 'other' ? ' selected' : ''}>Other</option>
      </select>
      <div class="fb-chips-row">
        <button class="date-pill ${feedbackUrgentFilter === 'urgent' ? 'active urgent-pill-active' : ''}" onclick="feedbackUrgentFilter=feedbackUrgentFilter==='urgent'?'all':'urgent';feedbackPage=1;admin()"><i class='bx bxs-bell-ring'></i> Urgent Only (${urgentCount})</button>
        <button class="date-pill ${feedbackRatingFilter === 'all' ? 'active' : ''}" onclick="feedbackRatingFilter='all';feedbackPage=1;admin()">All Ratings</button>
        <button class="date-pill ${feedbackRatingFilter === 'sat' ? 'active' : ''}" onclick="feedbackRatingFilter='sat';feedbackPage=1;admin()">4-5★ Satisfied</button>
        <button class="date-pill ${feedbackRatingFilter === 'neu' ? 'active' : ''}" onclick="feedbackRatingFilter='neu';feedbackPage=1;admin()">3★ Neutral</button>
        <button class="date-pill ${feedbackRatingFilter === 'diss' ? 'active' : ''}" onclick="feedbackRatingFilter='diss';feedbackPage=1;admin()">1-2★ Issues</button>
      </div>
      <div class="fb-alert-chips-row">
        <span style="font-size:12px;font-weight:700;color:var(--ink-2);margin-right:4px"><i class='bx bx-bell' style="color:var(--red)"></i> Staff Alerts:</span>
        <button class="date-pill ${feedbackAlertFilter === 'all' ? 'active' : ''}" onclick="feedbackAlertFilter='all';feedbackPage=1;admin()">All Alerts</button>
        <button class="date-pill ${feedbackAlertFilter === 'flagged' ? 'active alert-pill-active' : ''}" onclick="feedbackAlertFilter=feedbackAlertFilter==='flagged'?'all':'flagged';feedbackPage=1;admin()"><i class='bx bx-bell'></i> Flagged Attention (${flaggedCount})</button>
        <button class="date-pill ${feedbackAlertFilter === 'unacknowledged' ? 'active unack-pill-active' : ''}" onclick="feedbackAlertFilter=feedbackAlertFilter==='unacknowledged'?'all':'unacknowledged';feedbackPage=1;admin()"><i class='bx bx-time'></i> Unacknowledged (${unackCount})</button>
        <button class="date-pill ${feedbackAlertFilter === 'failed' ? 'active failed-pill-active' : ''}" onclick="feedbackAlertFilter=feedbackAlertFilter==='failed'?'all':'failed';feedbackPage=1;admin()"><i class='bx bx-error-circle'></i> Delivery Failed (${failedCount})</button>
      </div>
      <div class="fb-alert-chips-row">
        <span style="font-size:12px;font-weight:700;color:var(--ink-2);margin-right:4px"><i class='bx bx-conversation' style="color:#0f766e"></i> Patient Follow-Up:</span>
        <button class="date-pill ${feedbackFollowUpFilter === 'all' ? 'active' : ''}" onclick="feedbackFollowUpFilter='all';feedbackPage=1;admin()">All</button>
        <button class="date-pill ${feedbackFollowUpFilter === 'with_phone' ? 'active fu-pill-phone' : ''}" onclick="feedbackFollowUpFilter=feedbackFollowUpFilter==='with_phone'?'all':'with_phone';feedbackPage=1;admin()"><i class='bx bx-phone-call'></i> Has Phone (${followUpPhoneCount})</button>
        <button class="date-pill ${feedbackFollowUpFilter === 'pending' ? 'active fu-pill-pending' : ''}" onclick="feedbackFollowUpFilter=feedbackFollowUpFilter==='pending'?'all':'pending';feedbackPage=1;admin()"><i class='bx bx-time-five'></i> Awaiting Discussion (${followUpPendingCount})</button>
        <button class="date-pill ${feedbackFollowUpFilter === 'discussed' ? 'active fu-pill-discussed' : ''}" onclick="feedbackFollowUpFilter=feedbackFollowUpFilter==='discussed'?'all':'discussed';feedbackPage=1;admin()"><i class='bx bx-check-circle'></i> Discussed (${followUpDiscussedCount})</button>
        <button class="date-pill ${feedbackFollowUpFilter === 'sent' ? 'active fu-pill-sent' : ''}" onclick="feedbackFollowUpFilter=feedbackFollowUpFilter==='sent'?'all':'sent';feedbackPage=1;admin()"><i class='bx bx-send'></i> Follow-Up Sent (${followUpSentCount})</button>
      </div>
    </div>`;

  const itemsHtml = pageItems.length ? pageItems.map((r, idx) => {
    const timeStr = r.t ? new Date(r.t).toLocaleString() : 'N/A';
    const sScore = r.a?.q8 != null ? 5 - r.a.q8 : null;
    const itemAlerts = feedbackAlerts.filter((a) => a.feedback_id === r.id);
    const hasAlerts = itemAlerts.length > 0;
    const highestSev = itemAlerts[0]?.severity || (r.urgent ? 'critical' : null);
    const isNeedsAttention = hasAlerts || r.urgent;
    const isAllAcked = hasAlerts && itemAlerts.every((a) => a.acknowledged_at);

    const attentionBadge = isNeedsAttention
      ? `<span class="badge-attention"><i class='bx bx-bell'></i> Needs Attention</span>`
      : '';
    const severityBadge = highestSev
      ? `<span class="badge-severity badge-severity-${highestSev}"><i class='bx ${highestSev === 'critical' ? 'bxs-error-circle' : highestSev === 'high' ? 'bxs-error' : 'bx-info-circle'}'></i> ${highestSev.toUpperCase()}</span>`
      : '';
    const scoreBadge = sScore != null
      ? `<span class="badge-score ${sScore <= 2 ? 'badge-low' : sScore >= 4 ? 'badge-high' : 'badge-mid'}">${sScore}/5 – ${esc(Q.q8.o[r.a.q8][0])}</span>`
      : '';
    const sentimentBadge = r.sentiment
      ? `<span class="badge-sentiment ${esc(r.sentiment)}"><i class='bx ${r.sentiment === 'positive' ? 'bxs-smile' : r.sentiment === 'negative' ? 'bxs-angry' : 'bxs-meh'}'></i> ${esc(r.sentiment.toUpperCase())}</span>`
      : '';
    const urgentBadge = r.urgent
      ? `<span class="urgent-item-tag"><i class='bx bxs-bell-ring bx-tada'></i> URGENT ACTION</span>`
      : '';
    const hasPatientPhone = Boolean(r.patientPhone || r.patientFollowUpOptIn);
    const showFollowUpAction = hasPatientPhone || isNeedsAttention || (sScore != null && sScore <= 2) || r.followUpStatus !== 'none';
    const followUpPhoneBadge = hasPatientPhone
      ? `<span class="badge-followup-phone"><i class='bx bx-phone-call'></i> Patient Requested SMS</span>`
      : '';
    const followUpStatusBadge = r.followUpStatus === 'sent'
      ? `<span class="badge-followup-status status-sent"><i class='bx bx-check-double'></i> Follow-Up SMS Sent</span>`
      : r.followUpStatus === 'discussed'
        ? `<span class="badge-followup-status status-discussed"><i class='bx bx-conversation'></i> Discussed${r.assignedToName ? ` • ${esc(r.assignedToName)}` : ''}</span>`
        : showFollowUpAction
          ? `<span class="badge-followup-status status-pending"><i class='bx bx-time-five'></i> Awaiting Discussion</span>`
          : '';
    const followUpBtnLabel = r.followUpStatus === 'sent'
      ? 'View Follow-Up'
      : r.followUpStatus === 'discussed'
        ? (hasPatientPhone ? 'Review & Send SMS' : 'View Discussion')
        : 'Discuss & Follow-Up';
    const cat = r.a?.cat === 0 ? 'New Patient' : r.a?.cat === 1 ? 'Returning Patient' : '';
    const catBadge = cat ? `<span class="cohort-badge ${r.a?.cat === 0 ? 'new' : 'ret'}" style="margin-left:6px">${cat}</span>` : '';
    const timeSlot = r.a?.time != null ? Q.time.o[r.a.time]?.[0] : '';
    const delays = (r.a?.q4 || []).map((i) => Q.q4.o[i]?.[0]).filter(Boolean).join(', ');
    const issues = (r.a?.q6 || []).map((i) => Q.q6.o[i]?.[0]).filter(Boolean).join(', ');
    const safeId = adminSession?.isAdmin && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(r.id)
      ? r.id
      : '';
    const globalIdx = totalItems - (startIndex + idx);
    const respIdx = feedbackResponses.indexOf(r);
    return `<div class="fb-item fb-item-clickable ${r.urgent ? 'fb-item-urgent' : ''}" role="button" tabindex="0" aria-label="View full details for submission #${globalIdx}" data-fb-idx="${respIdx}" data-fb-num="${globalIdx}" onclick="openFeedbackDetail(+this.dataset.fbIdx, +this.dataset.fbNum)" onkeydown="if(event.target===this&&(event.key==='Enter'||event.key===' ')){event.preventDefault();openFeedbackDetail(+this.dataset.fbIdx, +this.dataset.fbNum)}">
      ${r.urgent ? `<div class="urgent-banner"><i class='bx bxs-bell-ring'></i> <strong>URGENT ATTENTION REQUIRED:</strong> ${esc(r.reason || 'Flagged for immediate review')}</div>` : ''}
      <div class="fb-meta">
        <span><b>#${globalIdx} • ${esc(r.dn || 'OPD Service')}</b> ${catBadge} ${timeSlot ? `• <small>${esc(timeSlot)}</small>` : ''}</span>
        <span class="fb-meta-right">${showFollowUpAction ? `<button class="adm-btn adm-btn-followup" onclick="event.stopPropagation();openFeedbackDetail(${respIdx}, ${globalIdx}, { focusFollowUp: true })" onkeydown="event.stopPropagation()"><i class='bx bx-message-square-check'></i> ${followUpBtnLabel}</button>` : ''}${hasAlerts && !isAllAcked ? `<button class="adm-btn adm-btn-ack" onclick="event.stopPropagation();acknowledgeAlert('${r.id}')" title="Acknowledge this feedback"><i class='bx bx-check-double'></i> Acknowledge</button>` : isAllAcked ? `<span class="badge-ack"><i class='bx bx-check-circle'></i> Acknowledged</span>` : ''}<span class="fb-view-hint"><i class='bx bx-expand-alt'></i> View details</span><i class='bx bx-calendar'></i> ${esc(timeStr)} ${safeId ? `<button class="adm-btn danger" onclick="event.stopPropagation();deleteFeedback('${safeId}')" onkeydown="event.stopPropagation()">Delete feedback</button>` : ''}</span>
      </div>
      <div style="margin:8px 0;display:flex;align-items:center;flex-wrap:wrap;gap:8px">
        ${attentionBadge}
        ${severityBadge}
        ${urgentBadge}
        ${scoreBadge}
        ${sentimentBadge}
        ${followUpPhoneBadge}
        ${followUpStatusBadge}
        <span class="hint" style="font-size:12px;margin:0">Lang: ${esc((r.detectedLang || r.l || 'en').toUpperCase())}</span>
        ${r.analysisSource ? `<span class="analysis-source-tag">${esc(r.analysisSource === 'llm' ? 'Gemini' : 'Fallback')}</span>` : ''}
      </div>
      ${delays ? `<div class="hint" style="margin:4px 0"><b>Delays noted:</b> ${esc(delays)}</div>` : ''}
      ${issues ? `<div class="hint" style="margin:4px 0"><b>Unpleasant experience / issues:</b> ${esc(issues)}</div>` : ''}
      ${r.a?.q9 ? `<div class="cm" style="margin-top:6px"><b>Requested additional services:</b> ${esc(r.a.q9)}</div>` : ''}
      ${r.a?.q10 ? `<div class="cm" style="margin-top:6px"><b>Comments / Suggestions:</b> ${esc(r.a.q10)}</div>` : ''}
      ${r.reason && !r.urgent ? `<div class="hint" style="margin-top:6px;font-style:italic"><i class='bx bx-info-circle'></i> ${esc(r.reason)}</div>` : ''}
      ${itemAlerts.map((a) => {
      const isSent = a.sent_at || ['sent', 'delivered', 'read', 'acknowledged'].includes(a.status);
      const isDelivered = a.delivered_at || ['delivered', 'read', 'acknowledged'].includes(a.status);
      const isRead = a.read_at || ['read', 'acknowledged'].includes(a.status);
      const isAck = a.acknowledged_at || a.status === 'acknowledged';
      const isFailed = a.status === 'failed';
      const fmtTime = (ts) => ts ? new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
      return `<div class="alert-timeline-card" onclick="event.stopPropagation()">
          <div class="alert-timeline-header">
            <span class="alert-timeline-contact"><i class='bx bx-broadcast' style="color:#2563eb;font-size:16px"></i> <b>${esc(a.recipient_name || 'Staff Contact')}</b> <small style="color:var(--ink-2)">(${esc(a.recipient_phone || '')})</small></span>
            <div style="display:flex;align-items:center;gap:6px">
              <span class="alert-timeline-status status-${esc(a.status)}">${esc(a.status)}</span>
              ${!isAck ? `<button class="adm-btn adm-btn-ack" onclick="event.stopPropagation();acknowledgeAlert('${a.id}')"><i class='bx bx-check-double'></i> Acknowledge</button>` : `<span class="badge-ack"><i class='bx bx-check-circle'></i> Ack</span>`}
            </div>
          </div>
          <div class="alert-timeline-track">
            <div class="at-step ${isSent ? 'done' : isFailed ? 'failed' : ''}">
              <span class="at-dot"></span>
              <span class="at-lbl">Sent${a.sent_at ? `<br><small>${fmtTime(a.sent_at)}</small>` : ''}</span>
            </div>
            <div class="at-step ${isDelivered ? 'done' : ''}">
              <span class="at-dot"></span>
              <span class="at-lbl">Delivered${a.delivered_at ? `<br><small>${fmtTime(a.delivered_at)}</small>` : ''}</span>
            </div>
            <div class="at-step ${isRead ? 'done' : ''}">
              <span class="at-dot"></span>
              <span class="at-lbl">Read${a.read_at ? `<br><small>${fmtTime(a.read_at)}</small>` : ''}</span>
            </div>
            <div class="at-step ${isAck ? 'done' : ''}">
              <span class="at-dot"></span>
              <span class="at-lbl">Acknowledged${a.acknowledged_at ? `<br><small>${fmtTime(a.acknowledged_at)}</small>` : ''}</span>
            </div>
          </div>
          ${a.last_error ? `<div class="alert-error-hint"><i class='bx bx-error-circle'></i> <b>Delivery issue:</b> ${esc(a.last_error)}</div>` : ''}
          ${String(a.provider_message_id || '').startsWith('mock_') ? `<div class="alert-error-hint"><i class='bx bx-test-tube'></i> <b>Dry-run only:</b> this alert was logged but NOT delivered. Set ALERTS_DRY_RUN=false on the server to send real SMS/email.</div>` : ''}
          ${a.acknowledged_at ? `<div class="alert-ack-note"><i class='bx bx-check-shield'></i> Acknowledged by <b>${esc(a.acknowledged_by || 'Staff')}</b> on ${new Date(a.acknowledged_at).toLocaleString()}</div>` : ''}
        </div>`;
    }).join('')}
    </div>`;
  }).join('') : `<div style="text-align:center;padding:32px 16px"><p class="hint">No feedback submissions match your active filter criteria.</p><button class="adm-btn" onclick="feedbackSearchQuery='';feedbackServiceFilter='all';feedbackRatingFilter='all';feedbackUrgentFilter='all';feedbackSentimentFilter='all';feedbackLanguageFilter='all';feedbackAlertFilter='all';feedbackFollowUpFilter='all';cohortFilter='all';setDateFilter('all');">Reset all filters</button></div>`;

  return dateBarHtml + `<div class="card">
    <div class="filter-bar">
      <div>
        <h3 style="margin:0">Feedback Submissions (${totalItems} of ${allR.length})</h3>
        <p class="hint" style="margin:2px 0 0">Showing submissions in reverse chronological order. New feedback appears automatically every few seconds.</p>
      </div>
      <div class="filter-pills">
        <button class="filter-pill ${cohortFilter === 'all' ? 'active' : ''}" onclick="cohortFilter='all';feedbackPage=1;admin()">All (${dateFiltered.length})</button>
        <button class="filter-pill ${cohortFilter === 'new' ? 'active' : ''}" onclick="cohortFilter='new';feedbackPage=1;admin()">New (${dateFiltered.filter((r) => r.a?.cat === 0).length})</button>
        <button class="filter-pill ${cohortFilter === 'returning' ? 'active' : ''}" onclick="cohortFilter='returning';feedbackPage=1;admin()">Returning (${dateFiltered.filter((r) => r.a?.cat === 1).length})</button>
      </div>
    </div>
    ${controlsHtml}
    ${itemsHtml}
    ${paginationHtml}
  </div>`;
}

function feedbackAnswerTone(key, idx) {
  if (idx == null) return '';
  if (key === 'q1' || key === 'q2' || key === 'q7') return idx <= 1 ? 'good' : idx === 2 ? 'mid' : 'bad';
  if (key === 'q3') return idx <= 1 ? 'good' : idx === 2 ? 'mid' : 'bad';
  if (key === 'q5') return idx === 0 ? 'good' : idx === 1 ? 'mid' : 'bad';
  if (key === 'q8') return idx <= 1 ? 'good' : idx === 2 ? 'mid' : 'bad';
  return '';
}

function openFeedbackDetail(respIdx, displayNum, options = {}) {
  const r = feedbackResponses[respIdx];
  const dialog = $('feedback-detail-dialog');
  if (!r || !dialog || typeof dialog.showModal !== 'function') return;
  activeDetailFeedbackId = r.id;
  activeDetailDisplayNum = displayNum;
  const a = r.a || {};
  const opt = (k) => (a[k] != null ? Q[k].o[a[k]]?.[0] || '–' : null);
  const multi = (k) => (Array.isArray(a[k]) ? a[k].map((i) => Q[k].o[i]?.[0]).filter(Boolean) : []);
  const sScore = a.q8 != null ? 5 - a.q8 : null;
  const scoreColor = sScore == null ? 'var(--ink-3)' : sScore >= 4 ? '#15803d' : sScore === 3 ? '#b45309' : '#b91c1c';
  const timeStr = r.t ? new Date(r.t).toLocaleString() : 'N/A';
  const langNames = { en: 'English', fr: 'Français', rw: 'Kinyarwanda' };

  $('feedback-detail-title').textContent = `#${displayNum} • ${r.dn || 'OPD Service'}`;
  $('feedback-detail-subtitle').textContent = `Submitted ${timeStr}${r.id ? ` • ID ${r.id}` : ''}`;

  const tile = (val, lbl, color = 'var(--navy)') => `<div class="chart-stat-tile"><span class="cst-num" style="color:${color};font-size:15px">${val}</span><span class="cst-lbl">${lbl}</span></div>`;
  $('feedback-detail-stats').innerHTML = [
    tile(sScore != null ? `${sScore}<small style="font-size:12px;font-weight:600"> / 5</small>` : '–', 'Overall Satisfaction', scoreColor),
    tile(esc(opt('cat') || '–'), 'Patient Category'),
    tile(esc(opt('time') || '–'), 'Visit Time'),
    tile(esc(opt('q3') || '–'), 'Wait Before Doctor'),
    tile(esc(langNames[r.l] || r.l || 'English'), 'Survey Language')
  ].join('');

  const singleRow = (k) => {
    const v = opt(k);
    const tone = feedbackAnswerTone(k, a[k]);
    return `<div class="fbd-row"><div class="fbd-q">${esc(Q[k].q[0])}</div><div class="fbd-a">${v ? `<span class="fbd-pill ${tone}">${esc(v)}</span>` : '<span class="fbd-empty">Not answered</span>'}</div></div>`;
  };
  const multiRow = (k) => {
    const vals = multi(k);
    const noneIdx = Q[k].o.length - 1;
    return `<div class="fbd-row"><div class="fbd-q">${esc(Q[k].q[0])}</div><div class="fbd-a">${vals.length ? a[k].map((i) => Q[k].o[i] ? `<span class="fbd-pill ${i === noneIdx ? 'good' : 'bad'}">${esc(Q[k].o[i][0])}</span>` : '').join('') : '<span class="fbd-empty">Not answered</span>'}</div></div>`;
  };
  const textRow = (k) => {
    const v = (a[k] || '').trim();
    return `<div class="fbd-row fbd-row-text"><div class="fbd-q">${esc(Q[k].q[0])}</div>${v ? `<div class="chart-record-comment"><i class='bx bxs-quote-left'></i><span>${esc(v)}</span></div>` : '<div class="fbd-a"><span class="fbd-empty">No comment provided</span></div>'}</div>`;
  };

  $('feedback-detail-body').innerHTML = `
    <section class="fbd-section fbd-analysis-section">
      <h4><i class='bx bx-brain'></i> AI Sentiment & Urgency Analysis</h4>
      <div class="fbd-analysis-grid">
        <div class="fbd-analysis-stat ${r.urgent ? 'stat-urgent' : 'stat-normal'}">
          <span class="fbd-as-label">Urgency Status</span>
          <span class="fbd-as-val">${r.urgent ? `<span class="badge-urgent-tag"><i class='bx bxs-bell-ring'></i> URGENT ACTION</span>` : '<span class="badge-normal-tag">Standard</span>'}</span>
        </div>
        <div class="fbd-analysis-stat">
          <span class="fbd-as-label">Sentiment</span>
          <span class="fbd-as-val">${r.sentiment ? `<span class="badge-sentiment ${esc(r.sentiment)}">${esc(r.sentiment.toUpperCase())}</span>` : '<span class="fbd-empty">Unclassified</span>'}</span>
        </div>
        <div class="fbd-analysis-stat">
          <span class="fbd-as-label">Detected Language</span>
          <span class="fbd-as-val"><b>${esc((r.detectedLang || r.l || 'en').toUpperCase())}</b></span>
        </div>
        <div class="fbd-analysis-stat">
          <span class="fbd-as-label">Analysis Engine</span>
          <span class="fbd-as-val"><b>${esc(r.analysisSource === 'llm' ? 'Gemini LLM' : r.analysisSource === 'fallback' ? 'Safety Net Fallback' : 'Automated')}</b></span>
        </div>
      </div>
      ${r.reason ? `<div class="fbd-reason-box"><i class='bx bx-info-circle'></i> <span><strong>Analysis Reason:</strong> ${esc(r.reason)}</span></div>` : ''}
      ${r.signals && r.signals.length ? `<div class="fbd-signals-row"><span class="fbd-signals-label">Triggered Signals:</span> ${r.signals.map((s) => `<span class="fbd-signal-chip">${esc(s)}</span>`).join('')}</div>` : ''}
    </section>
    ${renderFollowUpWorkflowSection(r)}
    ${(() => {
      const itemAlerts = feedbackAlerts.filter((a) => a.feedback_id === r.id);
      if (!itemAlerts.length) return '';
      return `<section class="fbd-section fbd-whatsapp-alert-section">
        <h4><i class='bx bx-broadcast' style="color:#2563eb"></i> Staff Alert & Delivery Tracking</h4>
        ${itemAlerts.map((a) => {
        const isSent = a.sent_at || ['sent', 'delivered', 'read', 'acknowledged'].includes(a.status);
        const isDelivered = a.delivered_at || ['delivered', 'read', 'acknowledged'].includes(a.status);
        const isRead = a.read_at || ['read', 'acknowledged'].includes(a.status);
        const isAck = a.acknowledged_at || a.status === 'acknowledged';
        const isFailed = a.status === 'failed';
        const fmtTime = (ts) => ts ? new Date(ts).toLocaleString() : '';
        return `<div class="alert-timeline-card" style="margin-bottom:12px">
            <div class="alert-timeline-header">
              <div>
                <strong>${esc(a.recipient_name || 'Staff Contact')}</strong> (${esc(a.recipient_phone || 'SMS / Email')})
                <span class="badge-severity badge-severity-${esc(a.severity || 'normal')}" style="margin-left:6px">${esc((a.severity || 'normal').toUpperCase())}</span>
              </div>
              <div style="display:flex;align-items:center;gap:8px">
                <span class="alert-timeline-status status-${esc(a.status)}">${esc(a.status)}</span>
                ${!isAck ? `<button class="adm-btn adm-btn-ack" onclick="acknowledgeAlert('${a.id}');closeFeedbackDetail();"><i class='bx bx-check-double'></i> Acknowledge Alert</button>` : `<span class="badge-ack"><i class='bx bx-check-circle'></i> Acknowledged</span>`}
              </div>
            </div>
            <div class="alert-timeline-track">
              <div class="at-step ${isSent ? 'done' : isFailed ? 'failed' : ''}">
                <span class="at-dot"></span>
                <span class="at-lbl">Sent${a.sent_at ? `<br><small>${fmtTime(a.sent_at)}</small>` : ''}</span>
              </div>
              <div class="at-step ${isDelivered ? 'done' : ''}">
                <span class="at-dot"></span>
                <span class="at-lbl">Delivered${a.delivered_at ? `<br><small>${fmtTime(a.delivered_at)}</small>` : ''}</span>
              </div>
              <div class="at-step ${isRead ? 'done' : ''}">
                <span class="at-dot"></span>
                <span class="at-lbl">Read${a.read_at ? `<br><small>${fmtTime(a.read_at)}</small>` : ''}</span>
              </div>
              <div class="at-step ${isAck ? 'done' : ''}">
                <span class="at-dot"></span>
                <span class="at-lbl">Acknowledged${a.acknowledged_at ? `<br><small>${fmtTime(a.acknowledged_at)}</small>` : ''}</span>
              </div>
            </div>
            ${a.last_error ? `<div class="alert-error-hint"><i class='bx bx-error-circle'></i> <b>Error:</b> ${esc(a.last_error)}</div>` : ''}
            ${String(a.provider_message_id || '').startsWith('mock_') ? `<div class="alert-error-hint"><i class='bx bx-test-tube'></i> <b>Dry-run only:</b> this alert was logged but NOT delivered. Set ALERTS_DRY_RUN=false on the server to send real SMS/email.</div>` : ''}
            ${a.acknowledged_at ? `<div class="alert-ack-note"><i class='bx bx-check-shield'></i> Acknowledged by ${esc(a.acknowledged_by || 'Staff')} at ${new Date(a.acknowledged_at).toLocaleString()}</div>` : ''}
          </div>`;
      }).join('')}
      </section>`;
    })()}
    <section class="fbd-section"><h4><i class='bx bx-list-check'></i> Survey Responses</h4>
      ${['q1', 'q2', 'q3'].map(singleRow).join('')}
      ${multiRow('q4')}
      ${singleRow('q5')}
      ${multiRow('q6')}
      ${['q7', 'q8'].map(singleRow).join('')}
    </section>
    <section class="fbd-section"><h4><i class='bx bx-message-square-detail'></i> Written Feedback</h4>
      ${textRow('q9')}
      ${textRow('q10')}
    </section>`;

  const safeId = adminSession?.isAdmin && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(r.id) ? r.id : '';
  const delBtn = $('feedback-detail-delete');
  if (delBtn) {
    delBtn.hidden = !safeId;
    delBtn.onclick = safeId ? () => { closeFeedbackDetail(); deleteFeedback(safeId); } : null;
  }
  dialog.showModal();
  const inner = dialog.querySelector ? dialog.querySelector('.chart-dialog-inner') : null;
  if (options && options.focusFollowUp) {
    const fuSection = $('fbd-followup-section');
    if (fuSection && typeof fuSection.scrollIntoView === 'function') {
      setTimeout(() => fuSection.scrollIntoView({ behavior: 'smooth', block: 'start' }), 40);
    } else if (inner) {
      inner.scrollTop = 0;
    }
  } else if (inner) {
    inner.scrollTop = 0;
  }
}

function closeFeedbackDetail() {
  activeDetailFeedbackId = null;
  activeDetailDisplayNum = null;
  const dialog = $('feedback-detail-dialog');
  if (dialog?.open) dialog.close();
}

function getAssigneeOptionsForRecord(r) {
  const seen = new Map();
  const addOpt = (id, name, username) => {
    const cleanId = String(id || '').trim();
    const cleanName = String(name || username || '').trim();
    if (!cleanId && !cleanName) return;
    const key = cleanId || cleanName.toLowerCase();
    if (!seen.has(key)) {
      seen.set(key, { id: cleanId || key, name: cleanName || cleanId, username: username || '' });
    }
  };
  (Array.isArray(dashboardAssignees) ? dashboardAssignees : []).forEach((u) => addOpt(u.id, u.name, u.username));
  if (adminSession?.user) {
    addOpt(adminSession.user.id, adminSession.user.name, adminSession.user.username);
  }
  if (r?.assignedToUserId || r?.assignedToName) {
    addOpt(r.assignedToUserId, r.assignedToName, '');
  }
  return Array.from(seen.values());
}

function renderFollowUpWorkflowSection(r, extra = {}) {
  const safeId = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(r.id) ? r.id : '';
  const langNames = { en: 'English', fr: 'Français', rw: 'Kinyarwanda' };
  const langLabel = langNames[r.l] || 'English';
  const assignees = getAssigneeOptionsForRecord(r);
  const selectedAssigneeId = r.assignedToUserId || adminSession?.user?.id || assignees[0]?.id || '';
  const selectedAssigneeName = r.assignedToName
    || assignees.find((a) => a.id === selectedAssigneeId)?.name
    || adminSession?.user?.name
    || 'Assigned Account Holder';

  const statusMeta = r.followUpStatus === 'sent'
    ? { cls: 'status-sent', icon: 'bx-check-double', label: 'Follow-Up SMS Sent' }
    : r.followUpStatus === 'discussed'
      ? { cls: 'status-discussed', icon: 'bx-conversation', label: 'Discussed by Committee' }
      : (r.followUpStatus === 'pending' || r.patientPhone || r.urgent)
        ? { cls: 'status-pending', icon: 'bx-time-five', label: 'Awaiting Discussion' }
        : { cls: 'status-none', icon: 'bx-message-square-dots', label: 'Optional Follow-Up' };

  const analysis = r.aiResponseAnalysis && typeof r.aiResponseAnalysis === 'object' ? r.aiResponseAnalysis : null;
  const briefIssues = Array.isArray(extra.keyIssues) ? extra.keyIssues : [];
  const briefRecAction = typeof extra.recommendedAction === 'string' ? extra.recommendedAction : '';
  const draftSmsValue = r.followUpSmsDraft || r.followUpSmsText || '';
  const smsLen = draftSmsValue.length;
  const smsSegments = smsLen === 0 ? 0 : smsLen <= 160 ? 1 : Math.ceil(smsLen / 153);
  const isMockSent = String(r.followUpMessageId || '').startsWith('mock_');
  const canPersist = Boolean(safeId);

  const contactBanner = r.patientPhone
    ? `<div class="fu-contact-banner has-phone">
        <div class="fu-contact-icon"><i class='bx bx-phone-call'></i></div>
        <div class="fu-contact-copy">
          <strong>Patient opted in for SMS follow-up: <code>${esc(r.patientPhone)}</code></strong>
          <span>Follow-up SMS will be drafted in <b>${esc(langLabel)}</b> and prompted for confirmation after committee discussion &amp; AI analysis.</span>
        </div>
      </div>`
    : `<div class="fu-contact-banner no-phone">
        <div class="fu-contact-icon"><i class='bx bx-shield-quarter'></i></div>
        <div class="fu-contact-copy">
          <strong>Anonymous submission (no patient phone number provided)</strong>
          <span>You can still assign an account holder, generate an AI brief, record committee discussion notes, and analyze your response for internal quality tracking.</span>
        </div>
      </div>`;

  const assigneeSelectHtml = assignees.length
    ? assignees.map((u) => {
      const label = u.username && u.name && u.username !== u.name ? `${u.name} (@${u.username})` : u.name;
      return `<option value="${esc(u.id)}" data-name="${esc(u.name)}"${u.id === selectedAssigneeId ? ' selected' : ''}>${esc(label)}</option>`;
    }).join('')
    : `<option value="${esc(selectedAssigneeId)}" data-name="${esc(selectedAssigneeName)}" selected>${esc(selectedAssigneeName)}</option>`;

  const briefHtml = r.aiBrief
    ? `<div class="fu-brief-card" id="fu-brief-box">
        <div class="fu-card-head">
          <span><i class='bx bx-sparkles'></i> <strong>AI Brief for ${esc(selectedAssigneeName)}</strong></span>
          <span class="fu-tag">Concise Summary</span>
        </div>
        <p class="fu-brief-text">${esc(r.aiBrief)}</p>
        ${briefIssues.length ? `<div class="fu-brief-issues"><span>Key issues:</span> ${briefIssues.map((it) => `<span class="fbd-signal-chip">${esc(it)}</span>`).join('')}</div>` : ''}
        ${briefRecAction ? `<div class="fu-brief-action"><i class='bx bx-bullseye'></i> <span><strong>Recommended focus:</strong> ${esc(briefRecAction)}</span></div>` : ''}
      </div>`
    : `<div class="fu-brief-empty" id="fu-brief-box">
        <i class='bx bx-sparkles'></i>
        <span>Click <strong>Generate AI Brief</strong> (or mark as discussed) to create a concise AI brief of the patient’s feedback and committee notes for the assigned account holder.</span>
      </div>`;

  const analysisHtml = analysis ? (() => {
    const isReady = analysis.verdict === 'ready';
    const score = Number.isFinite(Number(analysis.score)) ? Number(analysis.score) : null;
    const strengths = Array.isArray(analysis.strengths) ? analysis.strengths : [];
    const suggestions = Array.isArray(analysis.suggestions) ? analysis.suggestions : [];
    return `<div class="fu-analysis-card ${isReady ? 'verdict-ready' : 'verdict-improve'}" id="fu-analysis-box">
      <div class="fu-card-head">
        <span><i class='bx bx-analyse'></i> <strong>AI Analysis of Committee Response</strong></span>
        <div class="fu-analysis-badges">
          <span class="fu-verdict-pill ${isReady ? 'ready' : 'improve'}"><i class='bx ${isReady ? 'bx-check-circle' : 'bx-error-circle'}'></i> ${isReady ? 'Ready to Send' : 'Needs Improvement'}</span>
          ${score !== null ? `<span class="fu-score-pill">${score}/100</span>` : ''}
          ${analysis.source ? `<span class="analysis-source-tag">${esc(analysis.source === 'llm' ? 'Gemini AI' : 'Smart Analysis')}</span>` : ''}
        </div>
      </div>
      ${analysis.summary ? `<p class="fu-analysis-summary">${esc(analysis.summary)}</p>` : ''}
      ${strengths.length ? `<ul class="fu-analysis-list is-good">${strengths.map((s) => `<li><i class='bx bx-check'></i> <span>${esc(s)}</span></li>`).join('')}</ul>` : ''}
      ${suggestions.length ? `<ul class="fu-analysis-list is-tip">${suggestions.map((s) => `<li><i class='bx bx-bulb'></i> <span>${esc(s)}</span></li>`).join('')}</ul>` : ''}
    </div>`;
  })() : '';

  const sentBannerHtml = r.followUpStatus === 'sent'
    ? `<div class="fu-sent-banner">
        <div class="fu-sent-head">
          <span><i class='bx bx-check-double'></i> <strong>Follow-Up SMS Sent to Patient</strong></span>
          <small>${r.followUpSentBy ? `By ${esc(r.followUpSentBy)}` : ''}${r.followUpSentAt ? ` • ${esc(new Date(r.followUpSentAt).toLocaleString())}` : ''}</small>
        </div>
        ${r.followUpSmsText ? `<div class="fu-sent-text">“${esc(r.followUpSmsText)}”</div>` : ''}
        ${isMockSent ? `<div class="alert-error-hint" style="margin-top:8px"><i class='bx bx-test-tube'></i> <b>Dry-run mode:</b> This SMS was simulated (not sent via InTouch SMS). Set <code>ALERTS_DRY_RUN=false</code> on the server to send live SMS.</div>` : ''}
      </div>`
    : '';

  const showSmsBox = Boolean(r.patientPhone || draftSmsValue);

  return `<section class="fbd-section fbd-followup-section" id="fbd-followup-section">
    <div class="fu-section-head">
      <h4><i class='bx bx-conversation'></i> Committee Discussion, AI Brief &amp; Patient Follow-Up</h4>
      <span class="badge-followup-status ${statusMeta.cls}"><i class='bx ${statusMeta.icon}'></i> ${statusMeta.label}</span>
    </div>
    ${contactBanner}
    <div class="fu-step">
      <div class="fu-step-label"><span class="fu-step-num">1</span> Assign Account Holder &amp; AI Brief</div>
      <div class="fu-assignee-row">
        <select id="fu-assignee-select" class="fu-select" aria-label="Assigned account holder" ${canPersist ? '' : 'disabled'}>
          ${assigneeSelectHtml}
        </select>
        <button type="button" class="adm-btn" id="fu-brief-btn" onclick="generateFollowUpBrief('${esc(safeId)}')" ${canPersist ? '' : 'disabled'}>
          <i class='bx bx-sparkles'></i> Generate AI Brief
        </button>
      </div>
      ${briefHtml}
    </div>
    <div class="fu-step">
      <div class="fu-step-label"><span class="fu-step-num">2</span> Committee Discussion &amp; Resolution Message</div>
      <textarea id="fu-committee-notes" class="fu-textarea" rows="3" maxlength="2000" placeholder="Enter what the committee or assigned account holder discussed, the action taken, and the resolution to share back with the patient..." ${canPersist ? '' : 'disabled'}>${esc(r.committeeNotes || '')}</textarea>
      ${r.discussedAt ? `<div class="fu-meta-note"><i class='bx bx-check-circle'></i> Marked as discussed by <strong>${esc(r.discussedBy || 'Committee')}</strong> on ${esc(new Date(r.discussedAt).toLocaleString())}</div>` : ''}
      <div class="fu-actions-row">
        <button type="button" class="adm-btn primary" id="fu-discuss-btn" onclick="markDiscussedAndAnalyze('${esc(safeId)}')" ${canPersist ? '' : 'disabled'}>
          <i class='bx bx-check-shield'></i> ${r.followUpStatus === 'discussed' || r.followUpStatus === 'sent' ? 'Update Discussion &amp; Analyze with AI' : 'Mark as Discussed &amp; Analyze with AI'}
        </button>
        <button type="button" class="adm-btn" id="fu-analyze-btn" onclick="analyzeFollowUpResponse('${esc(safeId)}')" ${canPersist ? '' : 'disabled'}>
          <i class='bx bx-analyse'></i> Analyze Response
        </button>
      </div>
    </div>
    ${analysisHtml}
    ${showSmsBox ? `<div class="fu-step fu-sms-step">
      <div class="fu-step-label"><span class="fu-step-num">3</span> Patient Follow-Up SMS (${esc(langLabel)} • GSM-Safe)</div>
      <textarea id="fu-sms-draft" class="fu-textarea fu-sms-textarea" rows="3" maxlength="320" placeholder="AI will draft a concise, empathetic SMS here once you analyze the committee message, or you can write one directly..." oninput="updateFollowUpSmsCounter()" ${canPersist ? '' : 'disabled'}>${esc(draftSmsValue)}</textarea>
      <div class="fu-sms-footer">
        <span class="fu-sms-chars" id="fu-sms-chars">${smsLen} / 320 chars${smsSegments ? ` • ${smsSegments} SMS` : ''}</span>
        <button type="button" class="adm-btn adm-btn-send-sms" id="fu-send-btn" onclick="promptSendPatientSms('${esc(safeId)}')" ${(!canPersist || !r.patientPhone) ? 'disabled' : ''}>
          <i class='bx bx-paper-plane'></i> ${r.followUpStatus === 'sent' ? 'Send Follow-Up SMS Again' : 'Review &amp; Send SMS to Patient'}
        </button>
      </div>
    </div>` : ''}
    ${sentBannerHtml}
    <div id="fu-inline-status" class="fu-inline-status" role="status" aria-live="polite" hidden></div>
  </section>`;
}

function updateFollowUpSmsCounter() {
  const input = $('fu-sms-draft');
  const counter = $('fu-sms-chars');
  if (!input || !counter) return;
  const len = String(input.value || '').length;
  const segs = len === 0 ? 0 : len <= 160 ? 1 : Math.ceil(len / 153);
  counter.textContent = `${len} / 320 chars${segs ? ` • ${segs} SMS` : ''}`;
}

function setFollowUpInlineStatus(message, tone = 'info') {
  const el = $('fu-inline-status');
  if (!el) return;
  if (!message) {
    el.hidden = true;
    el.textContent = '';
    el.className = 'fu-inline-status';
    return;
  }
  el.hidden = false;
  el.className = `fu-inline-status tone-${tone}`;
  el.innerHTML = `<i class='bx ${tone === 'danger' ? 'bx-error-circle' : tone === 'success' ? 'bx-check-circle' : 'bx-loader-alt bx-spin'}'></i> <span>${esc(message)}</span>`;
}

function readFollowUpFormValues(r) {
  const select = $('fu-assignee-select');
  let assignedToUserId = r?.assignedToUserId || adminSession?.user?.id || '';
  let assignedToName = r?.assignedToName || adminSession?.user?.name || adminSession?.user?.username || 'Account Holder';
  if (select && select.value) {
    assignedToUserId = select.value;
    const selectedOpt = select.options?.[select.selectedIndex];
    assignedToName = selectedOpt?.dataset?.name || selectedOpt?.textContent || assignedToName;
  }
  const notesEl = $('fu-committee-notes');
  const committeeNotes = notesEl ? String(notesEl.value || '').trim() : (r?.committeeNotes || '');
  const smsEl = $('fu-sms-draft');
  const smsText = smsEl ? String(smsEl.value || '').trim() : (r?.followUpSmsDraft || r?.followUpSmsText || '');
  return { assignedToUserId, assignedToName, committeeNotes, smsText };
}

function syncFeedbackRecord(updatedRow, extra = {}) {
  if (!updatedRow || !updatedRow.id) return null;
  const mapped = toFeedbackResponse(updatedRow);
  const idx = feedbackResponses.findIndex((item) => item.id === mapped.id);
  if (idx >= 0) feedbackResponses[idx] = mapped;
  else feedbackResponses.push(mapped);
  const existingSection = $('fbd-followup-section');
  if (existingSection && activeDetailFeedbackId === mapped.id) {
    existingSection.outerHTML = renderFollowUpWorkflowSection(mapped, extra);
    uiCraft()?.refreshScrollMasks($('feedback-detail-dialog'));
  }
  if (tab === 'feedbacks') admin();
  return mapped;
}

function setFollowUpButtonsDisabled(disabled) {
  ['fu-brief-btn', 'fu-discuss-btn', 'fu-analyze-btn', 'fu-send-btn'].forEach((btnId) => {
    const btn = $(btnId);
    if (btn) btn.disabled = disabled;
  });
}

async function generateFollowUpBrief(feedbackId) {
  if (!feedbackId || followUpBusy) return;
  const r = feedbackResponses.find((item) => item.id === feedbackId);
  if (!r) return;
  const form = readFollowUpFormValues(r);
  followUpBusy = true;
  setFollowUpButtonsDisabled(true);
  setFollowUpInlineStatus(`Generating AI brief for ${form.assignedToName}…`, 'info');
  try {
    const res = await apiRequest(`/api/responses/${encodeURIComponent(feedbackId)}/followup/brief`, 'POST', {
      assignedToUserId: form.assignedToUserId,
      assignedToName: form.assignedToName,
      committeeNotes: form.committeeNotes
    });
    syncFeedbackRecord(res.feedback, {
      keyIssues: res.keyIssues,
      recommendedAction: res.recommendedAction
    });
    setFollowUpInlineStatus(`AI brief ready for ${form.assignedToName}.`, 'success');
    uiCraft()?.pulseConfirm($('fu-brief-btn'), { tone: 'info', message: `AI brief ready for ${form.assignedToName}` });
    uiCraft()?.highlightUpdated('#fu-brief-box');
  } catch (err) {
    setFollowUpInlineStatus(err?.details?.message || err?.message || 'Could not generate AI brief.', 'danger');
  } finally {
    followUpBusy = false;
    setFollowUpButtonsDisabled(false);
    const updated = feedbackResponses.find((item) => item.id === feedbackId);
    const sendBtn = $('fu-send-btn');
    if (sendBtn && updated && !updated.patientPhone) sendBtn.disabled = true;
  }
}

async function markDiscussedAndAnalyze(feedbackId) {
  if (!feedbackId || followUpBusy) return;
  const r = feedbackResponses.find((item) => item.id === feedbackId);
  if (!r) return;
  const form = readFollowUpFormValues(r);
  followUpBusy = true;
  setFollowUpButtonsDisabled(true);
  setFollowUpInlineStatus('Marking as discussed and running AI analysis on feedback & committee message…', 'info');
  try {
    const res = await apiRequest(`/api/responses/${encodeURIComponent(feedbackId)}/followup/discuss`, 'PATCH', {
      assignedToUserId: form.assignedToUserId,
      assignedToName: form.assignedToName,
      committeeNotes: form.committeeNotes
    });
    const updated = syncFeedbackRecord(res.feedback);
    followUpBusy = false;
    setFollowUpButtonsDisabled(false);
    const sendBtn = $('fu-send-btn');
    if (sendBtn && updated && !updated.patientPhone) sendBtn.disabled = true;

    if (res.canSendSms && (res.draftSms || updated?.followUpSmsDraft)) {
      uiCraft()?.pulseConfirm($('fu-discuss-btn'), { tone: 'success' });
      uiCraft()?.highlightUpdated('#fu-analysis-box');
      await promptSendPatientSms(feedbackId, {
        autoPrompted: true,
        analysis: res.analysis,
        draftSms: res.draftSms || updated?.followUpSmsDraft
      });
    } else if (res.canSendSms) {
      setFollowUpInlineStatus('Marked as discussed. Enter a resolution message and run Analyze Response to draft the patient SMS.', 'success');
      uiCraft()?.pulseConfirm($('fu-discuss-btn'), { tone: 'success', message: 'Marked as discussed' });
    } else {
      setFollowUpInlineStatus('Marked as discussed and analyzed. (This patient did not leave a phone number for SMS follow-up.)', 'success');
      uiCraft()?.pulseConfirm($('fu-discuss-btn'), { tone: 'success', message: 'Marked as discussed & analyzed' });
      uiCraft()?.highlightUpdated('#fu-analysis-box');
    }
  } catch (err) {
    followUpBusy = false;
    setFollowUpButtonsDisabled(false);
    setFollowUpInlineStatus(err?.details?.message || err?.message || 'Could not mark feedback as discussed.', 'danger');
  }
}

async function analyzeFollowUpResponse(feedbackId) {
  if (!feedbackId || followUpBusy) return;
  const r = feedbackResponses.find((item) => item.id === feedbackId);
  if (!r) return;
  const form = readFollowUpFormValues(r);
  if (!form.committeeNotes) {
    setFollowUpInlineStatus('Please enter the committee discussion or resolution message before running AI analysis.', 'danger');
    const notesEl = $('fu-committee-notes');
    if (notesEl && typeof notesEl.focus === 'function') notesEl.focus();
    return;
  }
  followUpBusy = true;
  setFollowUpButtonsDisabled(true);
  setFollowUpInlineStatus('Analyzing patient feedback and committee response with AI…', 'info');
  try {
    const res = await apiRequest(`/api/responses/${encodeURIComponent(feedbackId)}/followup/analyze`, 'POST', {
      assignedToUserId: form.assignedToUserId,
      assignedToName: form.assignedToName,
      committeeNotes: form.committeeNotes
    });
    const updated = syncFeedbackRecord(res.feedback);
    followUpBusy = false;
    setFollowUpButtonsDisabled(false);
    const sendBtn = $('fu-send-btn');
    if (sendBtn && updated && !updated.patientPhone) sendBtn.disabled = true;

    if (res.canSendSms && (res.draftSms || updated?.followUpSmsDraft)) {
      uiCraft()?.pulseConfirm($('fu-analyze-btn'), { tone: 'info' });
      uiCraft()?.highlightUpdated('#fu-analysis-box');
      await promptSendPatientSms(feedbackId, {
        autoPrompted: true,
        analysis: res.analysis,
        draftSms: res.draftSms || updated?.followUpSmsDraft
      });
    } else {
      setFollowUpInlineStatus('AI response analysis complete.', 'success');
      uiCraft()?.pulseConfirm($('fu-analyze-btn'), { tone: 'info', message: 'AI response analysis complete' });
      uiCraft()?.highlightUpdated('#fu-analysis-box');
    }
  } catch (err) {
    followUpBusy = false;
    setFollowUpButtonsDisabled(false);
    setFollowUpInlineStatus(err?.details?.message || err?.message || 'Could not analyze committee response.', 'danger');
  }
}

async function promptSendPatientSms(feedbackId, options = {}) {
  if (!feedbackId || followUpBusy) return;
  const r = feedbackResponses.find((item) => item.id === feedbackId);
  if (!r) return;
  if (!r.patientPhone) {
    setFollowUpInlineStatus('This patient did not leave a phone number for SMS follow-up.', 'danger');
    return;
  }
  const form = readFollowUpFormValues(r);
  const smsText = String(options.draftSms || form.smsText || r.followUpSmsDraft || r.followUpSmsText || '').trim();
  if (!smsText) {
    setFollowUpInlineStatus('Please draft or generate a follow-up SMS message before sending.', 'danger');
    const smsEl = $('fu-sms-draft');
    if (smsEl && typeof smsEl.focus === 'function') smsEl.focus();
    return;
  }

  const analysis = options.analysis || r.aiResponseAnalysis || null;
  const verdict = analysis?.verdict || 'ready';
  const score = Number.isFinite(Number(analysis?.score)) ? Number(analysis.score) : null;
  const topSuggestion = Array.isArray(analysis?.suggestions) && analysis.suggestions.length ? analysis.suggestions[0] : '';
  const langNames = { en: 'English', fr: 'Français', rw: 'Kinyarwanda' };

  const detailsHtml = `<div class="action-summary-card">
    <div class="action-summary-row">
      <span class="action-summary-label"><i class='bx bx-phone'></i> Patient Phone</span>
      <span class="action-summary-val"><code>${esc(r.patientPhone)}</code> (${esc(langNames[r.l] || 'English')})</span>
    </div>
    <div class="action-summary-row">
      <span class="action-summary-label"><i class='bx bx-user-check'></i> Assigned To</span>
      <span class="action-summary-val">${esc(form.assignedToName)}</span>
    </div>
    ${analysis ? `<div class="action-summary-row">
      <span class="action-summary-label"><i class='bx bx-analyse'></i> AI Evaluation</span>
      <span class="action-summary-val">${verdict === 'ready' ? 'Ready to Send' : 'Needs Improvement'}${score !== null ? ` (${score}/100)` : ''}</span>
    </div>` : ''}
    ${r.aiBrief ? `<div class="fu-dialog-brief"><strong>AI Brief:</strong> ${esc(r.aiBrief)}</div>` : ''}
    <div class="fu-dialog-sms-preview">
      <span class="fu-dialog-sms-label"><i class='bx bx-message-rounded-dots'></i> Follow-Up SMS to Send</span>
      <p>${esc(smsText)}</p>
    </div>
  </div>`;

  const description = verdict === 'needs_improvement' && topSuggestion
    ? `AI reviewed the committee message and suggests: ${topSuggestion} You can still send this SMS now or edit the draft first.`
    : options.autoPrompted
      ? 'AI has analyzed the patient’s feedback and the committee’s message, briefed the assigned account holder, and prepared this follow-up SMS. Send it to the patient now?'
      : 'Confirm sending this follow-up SMS to the patient who opted in for updates.';

  const confirmed = await showActionDialog({
    icon: 'bx-paper-plane',
    tone: verdict === 'needs_improvement' ? 'warning' : 'success',
    badge: options.autoPrompted ? 'AI Analysis Complete • Prompt to Send' : 'Patient Follow-Up SMS',
    title: 'Send Follow-Up SMS to Patient?',
    description,
    detailsHtml,
    confirmLabel: 'Send SMS to Patient',
    confirmIcon: 'bx-send',
    cancelLabel: 'Edit Draft First'
  });

  if (!confirmed) {
    const smsEl = $('fu-sms-draft');
    if (smsEl && typeof smsEl.focus === 'function') smsEl.focus();
    return;
  }

  followUpBusy = true;
  setFollowUpButtonsDisabled(true);
  setFollowUpInlineStatus('Sending follow-up SMS to patient…', 'info');
  try {
    const res = await apiRequest(`/api/responses/${encodeURIComponent(feedbackId)}/followup/send`, 'POST', {
      smsText,
      assignedToUserId: form.assignedToUserId,
      assignedToName: form.assignedToName,
      committeeNotes: form.committeeNotes
    });
    syncFeedbackRecord(res.feedback);
    uiCraft()?.pulseConfirm($('fu-send-btn'), { tone: 'success', message: 'Follow-up SMS dispatched' });
    uiCraft()?.highlightUpdated('.fu-sent-banner');
    await showNoticeDialog({
      icon: 'bx-check-double',
      tone: 'success',
      badge: res.dryRun ? 'Dry-Run Mode' : 'SMS Dispatched',
      title: 'Follow-Up SMS Sent',
      description: res.dryRun
        ? 'The follow-up SMS was logged in dry-run mode (ALERTS_DRY_RUN is enabled on the server).'
        : 'The follow-up SMS has been sent to the patient via InTouch SMS.',
      detailsHtml: `<div class="action-summary-card">
        <div class="action-summary-row">
          <span class="action-summary-label"><i class='bx bx-phone'></i> Recipient</span>
          <span class="action-summary-val"><code>${esc(res.maskedPhone || r.patientPhone)}</code></span>
        </div>
        <div class="action-summary-row">
          <span class="action-summary-label"><i class='bx bx-hash'></i> Message ID</span>
          <span class="action-summary-val"><code>${esc(String(res.messageId || 'sent'))}</code></span>
        </div>
        <div class="fu-dialog-sms-preview">
          <span class="fu-dialog-sms-label">Message Sent</span>
          <p>${esc(res.smsText || smsText)}</p>
        </div>
      </div>`
    });
  } catch (err) {
    setFollowUpInlineStatus(err?.details?.message || err?.message || 'Could not send patient follow-up SMS.', 'danger');
  } finally {
    followUpBusy = false;
    setFollowUpButtonsDisabled(false);
  }
}

async function deleteFeedback(id) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
    adminError = 'The feedback record ID is invalid.';
    admin();
    return;
  }
  const dialog = $('feedback-delete-dialog');
  if (!dialog || typeof dialog.showModal !== 'function') {
    adminError = 'The feedback deletion dialog is unavailable. Reload the page and try again.';
    admin();
    return;
  }
  pendingFeedbackDeleteId = id;
  $('feedback-delete-title').textContent = g(U.feedbackDeleteTitle);
  $('feedback-delete-description').textContent = g(U.feedbackDeleteDescription);
  $('feedback-delete-cancel').textContent = g(U.feedbackDeleteCancel);
  $('feedback-delete-confirm').textContent = g(U.feedbackDeleteConfirm);
  dialog.showModal();
}

function cancelFeedbackDelete() {
  pendingFeedbackDeleteId = null;
  const dialog = $('feedback-delete-dialog');
  if (dialog?.open) dialog.close();
}

async function confirmFeedbackDelete() {
  const id = pendingFeedbackDeleteId;
  if (!id) return;
  pendingFeedbackDeleteId = null;
  const dialog = $('feedback-delete-dialog');
  if (dialog?.open) dialog.close();
  try {
    await apiRequest(`/api/responses/${encodeURIComponent(id)}`, 'DELETE');
    feedbackResponses = feedbackResponses.filter((response) => response.id !== id);
    adminError = '';
    admin();
    uiCraft()?.pulseConfirm(null, { tone: 'danger', message: 'Feedback record deleted' });
  } catch (error) {
    console.error('Could not delete feedback:', error);
    adminError = 'The feedback could not be deleted. Refresh and try again.';
    admin();
  }
}

function renderDeptRows() {
  if (!cfg.depts.length) {
    return `<p class="hint" style="text-align:center;padding:24px">No services yet. Add your first service to start collecting feedback.</p>`;
  }
  return cfg.depts.map((d, i) => {
    const safeId = /^[a-zA-Z0-9_-]+$/.test(d.id) ? d.id : '';
    if (!safeId) return '';
    return `<article class="svc-row ${d.active ? '' : 'is-inactive'}" id="svc-row-${safeId}" style="--i:${i}">
      <div class="svc-icon" aria-hidden="true"><i class='bx ${d.active ? 'bx-plus-medical' : 'bx-pause-circle'}'></i></div>
      <div class="svc-info">
        <h4>${esc(d.n[0])}</h4>
        <span class="svc-status ${d.active ? 'on' : 'off'}"><span class="svc-dot"></span>${d.active ? 'Active in survey' : 'Hidden from survey'}</span>
      </div>
      <div class="svc-actions">
        ${d.active
        ? `<button class="adm-btn" type="button" id="svc-toggle-btn-${safeId}" onclick="setDepartmentActive('${safeId}',false)"><i class='bx bx-pause'></i> Deactivate</button>`
        : `<button class="adm-btn" type="button" id="svc-toggle-btn-${safeId}" onclick="setDepartmentActive('${safeId}',true)"><i class='bx bx-revision'></i> Restore</button>`}
        <button class="adm-btn danger" type="button" id="svc-del-btn-${safeId}" onclick="deleteDepartment('${safeId}')"><i class='bx bx-trash'></i> Delete</button>
      </div>
    </article>`;
  }).join('');
}

function updateDeptUI() {
  const card = document.querySelector('.svc-card');
  if (!card) return;
  const activeCount = cfg.depts.filter((d) => d.active).length;
  const countEl = card.querySelector('.svc-head-count');
  if (countEl) {
    countEl.textContent = `${activeCount} active • ${cfg.depts.length - activeCount} inactive • ${cfg.depts.length} total`;
  }
  const listEl = card.querySelector('.svc-list');
  if (listEl) {
    listEl.innerHTML = renderDeptRows();
  }
}

function deptUI() {
  if (!adminSession?.isAdmin) {
    return `<section class="card"><h3>Services</h3>${cfg.depts.map((d) => `<article class="pending-user"><div class="pending-user-details"><h4>${esc(d.n[0])}</h4></div><span class="user-role">${d.active ? 'Active' : 'Inactive'}</span></article>`).join('')}</section>`;
  }
  const activeCount = cfg.depts.filter((d) => d.active).length;
  return `<section class="card svc-card">
    <div class="svc-head">
      <div>
        <h3 style="margin:0">Visited Services</h3>
        <p class="hint svc-head-count" style="margin:4px 0 0">${activeCount} active • ${cfg.depts.length - activeCount} inactive • ${cfg.depts.length} total</p>
      </div>
      <button class="adm-btn primary" type="button" id="add-service-btn" onclick="add()"><i class='bx bx-plus'></i> Add service</button>
    </div>
    <div class="svc-list">${renderDeptRows()}</div>
  </section>`;
}

let actionDialogResolve = null;

function showActionDialog({ icon = 'bx-help-circle', tone = 'neutral', badge = '', title, description = '', detailsHtml = '', confirmLabel = 'Confirm', confirmIcon = '', cancelLabel = 'Cancel', hideCancel = false, input = null }) {
  const dialog = $('action-dialog');
  if (!dialog || typeof dialog.showModal !== 'function') {
    if (hideCancel) return Promise.resolve(true);
    if (input) return Promise.resolve(null);
    return Promise.resolve(typeof confirm === 'function' ? Boolean(confirm(description || title)) : true);
  }
  if (actionDialogResolve) actionDialogResolve(null);

  dialog.className = `feedback-delete-dialog action-dialog tone-${tone}`;
  const iconEl = $('action-dialog-icon');
  if (iconEl) iconEl.className = `bx ${icon}`;
  const badgeEl = $('action-dialog-badge');
  if (badgeEl) {
    badgeEl.textContent = badge || '';
    badgeEl.hidden = !badge;
  }
  const titleEl = $('action-dialog-title');
  if (titleEl) titleEl.textContent = title || '';
  const descEl = $('action-dialog-description');
  if (descEl) descEl.textContent = description || '';
  const detailsEl = $('action-dialog-details');
  if (detailsEl) {
    detailsEl.innerHTML = detailsHtml || '';
    detailsEl.hidden = !detailsHtml;
  }
  const cancelBtn = $('action-dialog-cancel');
  if (cancelBtn) {
    cancelBtn.textContent = cancelLabel;
    cancelBtn.hidden = Boolean(hideCancel);
  }
  const confirmBtn = $('action-dialog-confirm');
  if (confirmBtn) {
    confirmBtn.innerHTML = `${confirmIcon ? `<i class='bx ${confirmIcon}'></i> ` : ''}${esc(confirmLabel)}`;
    confirmBtn.className = `adm-btn ${tone === 'danger' ? 'danger' : 'primary'}`;
  }

  const field = $('action-dialog-field');
  const inputEl = $('action-dialog-input');
  const errorEl = $('action-dialog-error');
  if (errorEl) errorEl.textContent = '';
  if (field) field.hidden = !input;
  if (input && inputEl) {
    const labelEl = $('action-dialog-label');
    if (labelEl) labelEl.textContent = input.label || '';
    inputEl.value = input.value || '';
    inputEl.placeholder = input.placeholder || '';
    inputEl.maxLength = input.maxLength || 120;
  }

  return new Promise((resolve) => {
    actionDialogResolve = resolve;
    dialog.showModal();
    if (input && inputEl) setTimeout(() => inputEl.focus(), 30);
    else if (confirmBtn) confirmBtn.focus();
  });
}

function showNoticeDialog({ icon = 'bx-info-circle', tone = 'neutral', badge = '', title, description = '', detailsHtml = '', buttonLabel = 'Done', buttonIcon = 'bx-check' }) {
  return showActionDialog({
    icon,
    tone,
    badge,
    title,
    description,
    detailsHtml,
    confirmLabel: buttonLabel,
    confirmIcon: buttonIcon,
    hideCancel: true
  });
}

function submitActionDialog(event) {
  if (event) event.preventDefault();
  const dialog = $('action-dialog');
  const field = $('action-dialog-field');
  let value = true;
  if (field && !field.hidden) {
    value = $('action-dialog-input').value.trim();
    if (!value) {
      $('action-dialog-error').textContent = 'Please enter a name.';
      $('action-dialog-input').focus();
      return;
    }
  }
  const confirmBtn = $('action-dialog-confirm');
  if (confirmBtn) {
    const tone = dialog?.classList?.contains('tone-danger') ? 'danger'
      : dialog?.classList?.contains('tone-success') ? 'success'
      : 'brand';
    uiCraft()?.pulseConfirm(confirmBtn, { tone, haptic: true });
  }
  const resolve = actionDialogResolve;
  actionDialogResolve = null;
  if (dialog?.open) dialog.close();
  if (resolve) resolve(value);
}

function cancelActionDialog() {
  const dialog = $('action-dialog');
  const resolve = actionDialogResolve;
  actionDialogResolve = null;
  if (dialog?.open) dialog.close();
  if (resolve) resolve(null);
}

async function setDepartmentActive(id, active) {
  const dept = cfg.depts.find((d) => d.id === id);
  const name = dept?.n?.[0] || 'this service';
  const ok = await showActionDialog(active
    ? { icon: 'bx-revision', tone: 'success', title: 'Restore service?', description: `“${name}” will appear in the patient survey again.`, confirmLabel: 'Restore service', confirmIcon: 'bx-revision' }
    : { icon: 'bx-pause-circle', tone: 'warning', title: 'Deactivate service?', description: `“${name}” will be hidden from the patient survey. Existing feedback is kept and you can restore it at any time.`, confirmLabel: 'Deactivate', confirmIcon: 'bx-pause' });
  if (!ok) return;

  const toggleBtn = $(`svc-toggle-btn-${id}`);
  const delBtn = $(`svc-del-btn-${id}`);
  if (toggleBtn) {
    toggleBtn.disabled = true;
    toggleBtn.innerHTML = `<i class='bx bx-loader-alt bx-spin'></i> ${active ? 'Restoring…' : 'Deactivating…'}`;
  }
  if (delBtn) delBtn.disabled = true;

  try {
    await apiRequest(`/api/admin/departments/${encodeURIComponent(id)}`, 'PATCH', { active });
    if (dept) dept.active = active;
    sv('dmc_c', cfg);
    updateDeptUI();
    uiCraft()?.pulseConfirm(null, {
      tone: active ? 'success' : 'info',
      message: `${name} ${active ? 'restored' : 'deactivated'}`
    });
    uiCraft()?.highlightUpdated(`#svc-row-${id}`);
  } catch (error) {
    console.error('Could not update the service:', error);
    if (toggleBtn) {
      toggleBtn.disabled = false;
      toggleBtn.innerHTML = active ? "<i class='bx bx-revision'></i> Restore" : "<i class='bx bx-pause'></i> Deactivate";
    }
    if (delBtn) delBtn.disabled = false;
    await showNoticeDialog({
      icon: 'bx-error-circle',
      tone: 'danger',
      badge: 'Service Update Failed',
      title: 'Could Not Update Service',
      description: 'The service could not be updated. Please try again.'
    });
  }
}

async function deleteDepartment(id) {
  const dept = cfg.depts.find((d) => d.id === id);
  const name = dept?.n?.[0] || 'this service';
  const ok = await showActionDialog({
    icon: 'bx-trash', tone: 'danger',
    title: 'Delete service?',
    description: `“${name}” will be permanently removed from the services list. Past feedback for this service is kept. This action cannot be undone.`,
    confirmLabel: 'Delete service', confirmIcon: 'bx-trash'
  });
  if (!ok) return;

  const row = $(`svc-row-${id}`);
  const delBtn = $(`svc-del-btn-${id}`);
  const toggleBtn = $(`svc-toggle-btn-${id}`);

  if (delBtn) {
    delBtn.disabled = true;
    delBtn.innerHTML = "<i class='bx bx-loader-alt bx-spin'></i> Deleting…";
  }
  if (toggleBtn) toggleBtn.disabled = true;
  if (row) row.classList.add('is-deleting');

  try {
    await apiRequest(`/api/admin/departments/${encodeURIComponent(id)}`, 'DELETE');
    cfg.depts = cfg.depts.filter((d) => d.id !== id);
    sv('dmc_c', cfg);
    uiCraft()?.pulseConfirm(delBtn, { tone: 'danger', message: `Deleted service: ${name}` });

    if (row) {
      row.classList.remove('is-deleting');
      row.classList.add('is-deleted');
      setTimeout(() => {
        if (row.parentNode) row.remove();
        updateDeptUI();
      }, 280);
    } else {
      updateDeptUI();
    }
  } catch (error) {
    console.error('Could not delete the service:', error);
    if (row) row.classList.remove('is-deleting');
    if (delBtn) {
      delBtn.disabled = false;
      delBtn.innerHTML = "<i class='bx bx-trash'></i> Delete";
    }
    if (toggleBtn) toggleBtn.disabled = false;
    await showNoticeDialog({
      icon: 'bx-error-circle',
      tone: 'danger',
      badge: 'Service Delete Failed',
      title: 'Could Not Delete Service',
      description: 'The service could not be deleted. Please try again.'
    });
  }
}

async function add() {
  const n = await showActionDialog({
    icon: 'bx-plus-medical', tone: 'neutral',
    title: 'Add visited service',
    description: 'The new service will immediately appear as an option in the patient survey.',
    confirmLabel: 'Add service', confirmIcon: 'bx-plus',
    input: { label: 'Service name', placeholder: 'e.g. Cardiology', maxLength: 120 }
  });
  if (!n) return;

  const addBtn = $('add-service-btn');
  if (addBtn) {
    addBtn.disabled = true;
    addBtn.innerHTML = "<i class='bx bx-loader-alt bx-spin'></i> Adding…";
  }

  try {
    const created = await apiRequest('/api/admin/departments', 'POST', { name: n });
    if (created?.id) {
      cfg.depts.push({
        id: created.id,
        n: created.labels || [n, n, n],
        active: created.is_active !== false
      });
      sv('dmc_c', cfg);
    }
    updateDeptUI();
    uiCraft()?.pulseConfirm(addBtn, { tone: 'success', message: `Added service: ${n}` });
    if (created?.id) uiCraft()?.highlightUpdated(`#svc-row-${created.id}`);
  } catch (error) {
    console.error('Could not add the service:', error);
    await showNoticeDialog({
      icon: 'bx-error-circle',
      tone: 'danger',
      badge: 'Service Creation Failed',
      title: 'Could Not Add Service',
      description: 'The service could not be added. Please try again.'
    });
  } finally {
    if (addBtn) {
      addBtn.disabled = false;
      addBtn.innerHTML = "<i class='bx bx-plus'></i> Add service";
    }
  }
}

function deptsPerfUI() {
  const allR = feedbackResponses;
  if (!allR.length) return `<div class="card"><p class="hint">No responses yet to calculate department performance.</p></div>`;

  const dateFiltered = getFilteredResponses();
  const dMap = {};
  dateFiltered.forEach((r) => {
    const name = r.dn || 'Unknown';
    if (!dMap[name]) dMap[name] = { total: 0, newP: 0, retP: 0, scores: [], delays: 0, issues: 0 };
    const d = dMap[name];
    d.total += 1;
    if (r.a?.cat === 0) d.newP += 1;
    else if (r.a?.cat === 1) d.retP += 1;
    if (r.a?.q8 != null) d.scores.push(5 - r.a.q8);
    if (r.a?.q4?.length && !r.a.q4.includes(Q.q4.o.length - 1)) d.delays += 1;
    if (r.a?.q6?.length && !r.a.q6.includes(Q.q6.o.length - 1)) d.issues += 1;
  });

  let list = Object.entries(dMap).map(([name, d]) => {
    const avg = d.scores.length ? (d.scores.reduce((a, b) => a + b, 0) / d.scores.length).toFixed(1) : '–';
    const num = d.scores.length ? (d.scores.reduce((a, b) => a + b, 0) / d.scores.length) : 5;
    const satPct = d.scores.length ? Math.round(d.scores.filter((s) => s >= 4).length / d.scores.length * 100) : 0;
    const dissPct = d.scores.length ? Math.round(d.scores.filter((s) => s <= 2).length / d.scores.length * 100) : 0;
    const delayPct = Math.round(d.delays / d.total * 100);
    const issuePct = Math.round(d.issues / d.total * 100);
    return { name, ...d, avg, num, satPct, dissPct, delayPct, issuePct };
  });

  if (deptSearchQuery.trim()) {
    const q = deptSearchQuery.trim().toLowerCase();
    list = list.filter((d) => d.name.toLowerCase().includes(q));
  }

  if (deptIssueFilter === 'delay') {
    list = list.filter((d) => d.delayPct > 20);
  } else if (deptIssueFilter === 'dissatisfied') {
    list = list.filter((d) => d.dissPct > 15);
  } else if (deptIssueFilter === 'top') {
    list = list.filter((d) => d.num >= 4.0);
  }

  list.sort((a, b) => {
    if (deptSortKey === 'avg') return b.num - a.num;
    if (deptSortKey === 'diss') return b.dissPct - a.dissPct;
    if (deptSortKey === 'delay') return b.delayPct - a.delayPct;
    return b.total - a.total;
  });

  const rows = list.length ? list.map((d, i) => {
    const scoreCls = d.num < 3 ? 'badge-low' : d.num >= 4 ? 'badge-high' : 'badge-mid';
    return `<tr>
      <td><b>#${i + 1}</b></td>
      <td><b>${esc(d.name)}</b></td>
      <td><b>${d.total}</b></td>
      <td><span class="cohort-badge new">${d.newP}</span></td>
      <td><span class="cohort-badge ret">${d.retP}</span></td>
      <td><span class="badge-score ${scoreCls}">${d.avg} / 5</span></td>
      <td><span style="color:#03543f;font-weight:600">${d.satPct}%</span></td>
      <td><span style="color:${d.dissPct > 15 ? '#c81e1e' : 'inherit'};font-weight:600">${d.dissPct}%</span></td>
      <td>${d.delayPct > 25 ? `<span style="color:#c81e1e;font-weight:600">${d.delayPct}%</span>` : `${d.delayPct}%`}</td>
      <td>${d.issuePct > 15 ? `<span style="color:#c81e1e;font-weight:600">${d.issuePct}%</span>` : `${d.issuePct}%`}</td>
    </tr>`;
  }).join('') : `<tr><td colspan="10" style="text-align:center;padding:24px"><span class="hint">No services match the active matrix filter.</span></td></tr>`;

  const dateBarHtml = renderDateFilterBar('Department Matrix');

  return dateBarHtml + `<div class="card">
    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:12px">
      <div>
        <h3 style="margin:0"><i class='bx bx-buildings'></i> Department Performance Matrix (${list.length} Services)</h3>
        <p class="hint" style="margin:2px 0 0">Comparative volume, patient cohort splits, satisfaction ratings, and delay incidence.</p>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button class="adm-btn primary" onclick="exportExcel('departments')"><i class='bx bx-download'></i> Export Matrix XLSX</button>
        <button class="adm-btn" onclick="exportPptx('departments')"><i class='bx bx-slideshow'></i> Export Matrix PPTX</button>
      </div>
    </div>
    <div class="fb-controls-bar">
      <div class="dept-search-wrap">
        <i class='bx bx-search'></i>
        <input type="search" placeholder="Search department name…" value="${esc(deptSearchQuery)}" oninput="deptSearchQuery=this.value;admin()">
      </div>
      <div class="filter-pills">
        <button class="filter-pill ${deptIssueFilter === 'all' ? 'active' : ''}" onclick="deptIssueFilter='all';admin()">All Services</button>
        <button class="filter-pill ${deptIssueFilter === 'delay' ? 'active' : ''}" onclick="deptIssueFilter='delay';admin()">High Delay (&gt;20%)</button>
        <button class="filter-pill ${deptIssueFilter === 'dissatisfied' ? 'active' : ''}" onclick="deptIssueFilter='dissatisfied';admin()">Needs Attention (&gt;15% Dissatisfied)</button>
        <button class="filter-pill ${deptIssueFilter === 'top' ? 'active' : ''}" onclick="deptIssueFilter='top';admin()">Top Rated (&ge;4.0★)</button>
      </div>
    </div>
    <div class="dept-table-wrap">
      <table class="dept-table">
        <thead>
          <tr>
            <th>Rank</th>
            <th>Department / Service</th>
            <th style="cursor:pointer" onclick="deptSortKey='total';admin()">Reviews <i class='bx bx-sort'></i></th>
            <th>New</th>
            <th>Returning</th>
            <th style="cursor:pointer" onclick="deptSortKey='avg';admin()">Avg Score <i class='bx bx-sort'></i></th>
            <th>Satisfied (4-5★)</th>
            <th style="cursor:pointer" onclick="deptSortKey='diss';admin()">Dissatisfied (&le;2★) <i class='bx bx-sort'></i></th>
            <th style="cursor:pointer" onclick="deptSortKey='delay';admin()">Delay Rate <i class='bx bx-sort'></i></th>
            <th>Issue Rate</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  </div>`;
}

function exportUI() {
  const filtered = getFilteredResponses();
  const dateLabel = getDateFilterLabel();
  const dateBarHtml = renderDateFilterBar('Export Center');
  return dateBarHtml + `<div class="card">
    <div class="export-banner">
      <img src="logo.svg" alt="DMC" width="760" height="221" decoding="async">
      <div>
        <h3>DMC Hospital — Data &amp; Presentation Export Center</h3>
        <p>Download executive Excel workbooks and PowerPoint presentations with the official DMC logo, brand colors, visual charts, and active date filters applied (${filtered.length} records • ${esc(dateLabel)}).</p>
      </div>
    </div>
    <div class="export-grid">
      <div class="export-card">
        <div>
          <i class='bx bx-slideshow export-icon'></i>
          <h4>Visual Charts &amp; Executive Deck</h4>
          <p>Export a widescreen 16:9 PowerPoint presentation featuring visual Donut &amp; Bar charts, KPI scorecards, and service benchmarks matching your active chart view (${esc(dateLabel)}).</p>
        </div>
        <div class="report-actions">
          <button class="btn" onclick="exportPptx('visuals')"><i class='bx bx-slideshow'></i> Download Visuals PPTX</button>
          <button class="adm-btn" onclick="openPresentationMode()"><i class='bx bx-tv'></i> Launch Presentation Mode</button>
        </div>
      </div>
      <div class="export-card">
        <div>
          <i class='bx bx-file-blank export-icon'></i>
          <h4>Complete Survey Dataset</h4>
          <p>Export raw patient feedback records including all 18 questionnaire variables, exact timestamps, visited departments, patient cohort, and full comments for ${esc(dateLabel)}.</p>
        </div>
        <div class="report-actions">
          <button class="btn" onclick="exportExcel('full')"><i class='bx bx-download'></i> Download XLSX (${filtered.length})</button>
          <button class="adm-btn" onclick="exportPptx('full')"><i class='bx bx-slideshow'></i> Download PPTX (${filtered.length})</button>
        </div>
      </div>
      <div class="export-card">
        <div>
          <i class='bx bx-buildings export-icon'></i>
          <h4>Department Performance Report</h4>
          <p>Aggregated department statistics: review counts, patient split (new vs returning), average satisfaction rating, satisfaction rate, and delay frequency.</p>
        </div>
        <div class="report-actions">
          <button class="btn" onclick="exportExcel('departments')"><i class='bx bx-download'></i> Download XLSX</button>
          <button class="adm-btn" onclick="exportPptx('departments')"><i class='bx bx-slideshow'></i> Download PPTX</button>
        </div>
      </div>
      <div class="export-card">
        <div>
          <i class='bx bx-user-check export-icon'></i>
          <h4>Patient Cohort Summary</h4>
          <p>Comparative analytics and loyalty breakdown comparing First-Time / New Patients versus Returning Patients across satisfaction, delays, and care quality.</p>
        </div>
        <div class="report-actions">
          <button class="btn" onclick="exportExcel('patients')"><i class='bx bx-download'></i> Download XLSX</button>
          <button class="adm-btn" onclick="exportPptx('patients')"><i class='bx bx-slideshow'></i> Download PPTX</button>
        </div>
      </div>
    </div>
  </div>`;
}

function stats() {
  const allR = feedbackResponses;
  const tools = `<div class=card><h3>${adminSession?.isAdmin ? 'Management Tools' : 'Reports'}</h3><div class=tools>${adminSession?.isAdmin ? `<button onclick="seed()"><i class='bx bx-data'></i> Load demo data (60 reviews)</button><button onclick="unseed()"><i class='bx bx-eraser'></i> Remove demo data</button>` : ''}<button class="adm-btn primary" onclick="exportExcel('full')"><i class='bx bx-download'></i> Export Full Dataset XLSX</button><button class="adm-btn primary" onclick="exportPptx('visuals')"><i class='bx bx-slideshow'></i> Export Visuals PPTX</button><button class="adm-btn" onclick="openPresentationMode()"><i class='bx bx-tv'></i> Presentation Mode</button>${adminSession?.isAdmin ? '<button onclick="clearResponses()"><i class=\'bx bx-trash\'></i> Clear all</button>' : ''}</div></div>`;
  if (!allR.length) return `<div class="card"><p class="hint">No responses recorded yet.</p></div>` + tools;

  const dateFiltered = getFilteredResponses();
  const dateBarHtml = renderDateFilterBar('Analytics & Cohorts');
  if (!dateFiltered.length) {
    return dateBarHtml + `<div class="card"><p class="hint">No responses recorded for ${esc(getDateFilterLabel())}. Try selecting "All Time" or adjusting the date range.</p></div>` + tools;
  }

  const newCount = dateFiltered.filter((r) => r.a?.cat === 0).length;
  const retCount = dateFiltered.filter((r) => r.a?.cat === 1).length;
  const R = cohortFilter === 'new' ? dateFiltered.filter((r) => r.a?.cat === 0) : cohortFilter === 'returning' ? dateFiltered.filter((r) => r.a?.cat === 1) : dateFiltered;
  const n = R.length;

  // Cohort deep-dive stats
  const cohortCalc = (sub) => {
    const scores = sub.filter((r) => r.a?.q8 != null).map((r) => 5 - r.a.q8);
    const avg = scores.length ? (scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(1) : '–';
    const sat = scores.length ? Math.round(scores.filter((s) => s >= 4).length / scores.length * 100) : 0;
    const diss = scores.length ? Math.round(scores.filter((s) => s <= 2).length / scores.length * 100) : 0;
    const delays = sub.length ? Math.round(sub.filter((r) => r.a?.q4?.length && !r.a.q4.includes(Q.q4.o.length - 1)).length / sub.length * 100) : 0;
    const docGood = sub.length ? Math.round(sub.filter((r) => r.a?.q5 === 0).length / sub.length * 100) : 0;
    return { count: sub.length, avg, sat, diss, delays, docGood };
  };
  const newStats = cohortCalc(dateFiltered.filter((r) => r.a?.cat === 0));
  const retStats = cohortCalc(dateFiltered.filter((r) => r.a?.cat === 1));

  // Current view stats
  const s8 = R.filter((r) => r.a.q8 != null).map((r) => 5 - r.a.q8);
  const avg = s8.length ? (s8.reduce((a, b) => a + b, 0) / s8.length).toFixed(1) : '–';
  const pos = s8.length ? Math.round(s8.filter((x) => x >= 4).length / s8.length * 100) : 0;
  const neg = s8.length ? Math.round(s8.filter((x) => x <= 2).length / s8.length * 100) : 0;

  const tl = (f, lb) => {
    const m = {};
    R.forEach((r) => [].concat(f(r)).forEach((x) => {
      if (x != null && x !== '') m[x] = (m[x] || 0) + 1;
    }));
    return Object.entries(m).map(([k, v]) => [lb ? lb(k) : k, v]).sort((a, b) => b[1] - a[1]);
  };
  const q = (k, ex) => tl((r) => r.a[k], (v) => Q[k].o[+v][0]).filter((e) => !ex || e[0] !== Q[k].o[Q[k].o.length - 1][0]);
  const good = (k) => {
    const v = R.filter((r) => r.a[k] != null);
    return v.length ? Math.round(v.filter((r) => r.a[k] <= 1).length / v.length * 100) : 0;
  };
  const cd = (t, b) => `<div class=card><h3>${t}</h3>${b}</div>`;

  // Department rankings in current cohort view
  const dStats = {};
  R.forEach((r) => {
    const name = r.dn || 'Unknown';
    if (!dStats[name]) dStats[name] = { total: 0, scores: [] };
    dStats[name].total += 1;
    if (r.a?.q8 != null) dStats[name].scores.push(5 - r.a.q8);
  });
  const rankings = Object.entries(dStats).map(([name, data]) => {
    const score = data.scores.length ? (data.scores.reduce((a, b) => a + b, 0) / data.scores.length).toFixed(1) : '–';
    const num = data.scores.length ? (data.scores.reduce((a, b) => a + b, 0) / data.scores.length) : 5;
    const diss = data.scores.length ? Math.round(data.scores.filter((s) => s <= 2).length / data.scores.length * 100) : 0;
    return { name, total: data.total, score, num, diss };
  }).sort((a, b) => a.num - b.num);

  const rankHtml = rankings.map((d, idx) => {
    const cls = d.num < 3 ? 'badge-low' : d.num >= 4 ? 'badge-high' : 'badge-mid';
    return `<div class="rank-row">
      <span><b>#${idx + 1}</b> ${esc(d.name)} <small style="opacity:.7">(${d.total} reviews)</small></span>
      <span>
        ${d.diss > 0 ? `<small style="color:#c81e1e;margin-right:8px">${d.diss}% dissatisfied</small>` : ''}
        <span class="badge-score ${cls}">${d.score} / 5</span>
      </span>
    </div>`;
  }).join('');

  const filterBarHtml = `<div class="filter-bar">
    <div>
      <h3 style="margin:0"><i class='bx bx-filter-alt'></i> Patient Cohort View</h3>
      <p class="hint" style="margin:2px 0 0">Filter analytics by patient visit category.</p>
    </div>
    <div class="filter-pills">
      <button class="filter-pill ${cohortFilter === 'all' ? 'active' : ''}" onclick="cohortFilter='all';admin()">All Patients (${dateFiltered.length})</button>
      <button class="filter-pill ${cohortFilter === 'new' ? 'active' : ''}" onclick="cohortFilter='new';admin()">New Patients (${newCount})</button>
      <button class="filter-pill ${cohortFilter === 'returning' ? 'active' : ''}" onclick="cohortFilter='returning';admin()">Returning (${retCount})</button>
    </div>
  </div>`;

  const cohortCardHtml = `<div class="card">
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
      <h3 style="margin:0"><i class='bx bx-user-pin'></i> Cohort Performance: New vs. Returning Patients</h3>
      <span class="hint" style="margin:0">Submissions in range: ${dateFiltered.length}</span>
    </div>
    <div class="cohort-grid">
      <div class="cohort-card">
        <div class="cohort-header">
          <h4><i class='bx bx-user-plus' style="color:#0369a1"></i> New Patients</h4>
          <span class="cohort-badge new">${newStats.count} visits (${dateFiltered.length ? Math.round(newStats.count / dateFiltered.length * 100) : 0}%)</span>
        </div>
        <div class="cohort-metrics">
          <div class="cohort-metric"><span>Avg Score</span><b>${newStats.avg}/5</b></div>
          <div class="cohort-metric"><span>Satisfied</span><b>${newStats.sat}%</b></div>
          <div class="cohort-metric"><span>Delay Rate</span><b>${newStats.delays}%</b></div>
          <div class="cohort-metric"><span>Doctor Care</span><b>${newStats.docGood}%</b></div>
        </div>
      </div>
      <div class="cohort-card">
        <div class="cohort-header">
          <h4><i class='bx bx-user-check' style="color:#92400e"></i> Returning Patients</h4>
          <span class="cohort-badge ret">${retStats.count} visits (${dateFiltered.length ? Math.round(retStats.count / dateFiltered.length * 100) : 0}%)</span>
        </div>
        <div class="cohort-metrics">
          <div class="cohort-metric"><span>Avg Score</span><b>${retStats.avg}/5</b></div>
          <div class="cohort-metric"><span>Satisfied</span><b>${retStats.sat}%</b></div>
          <div class="cohort-metric"><span>Delay Rate</span><b>${retStats.delays}%</b></div>
          <div class="cohort-metric"><span>Doctor Care</span><b>${retStats.docGood}%</b></div>
        </div>
      </div>
    </div>
  </div>`;

  const chartModeBarHtml = renderChartModeSwitcherBar(statsChartMode, 'Analytics & Cohorts Visuals');

  // Visual Bar / Donut data formatting
  const deptBars = tl((r) => r.dn).slice(0, 10).map(([k, v], idx) => [k, v, CHART_PALETTE[idx % CHART_PALETTE.length]]);
  const waitTimes = q('q3').map(([k, v]) => [k, v, k.toLowerCase().includes('less') || k.includes('15') ? '#10b981' : k.includes('30') ? '#0284c7' : k.includes('60') ? '#f59e0b' : '#e54b2b']);
  const delayHotspots = q('q4', 1).map(([k, v], idx) => [k, v, ['#e54b2b', '#dc2626', '#ea580c', '#d97706', '#f59e0b', '#b91c1c'][idx % 6]]);
  const issueHotspots = q('q6', 1).map(([k, v], idx) => [k, v, ['#ea580c', '#e54b2b', '#f59e0b', '#dc2626', '#d97706', '#9a3412'][idx % 6]]);
  const qualityScores = [['Reception Staff Care', good('q1'), '#059669'], ['Cashier & Billing Experience', good('q2'), '#0284c7'], ['Hospital Cleanliness Rating', good('q7'), '#10b981']];
  const doctorCare = q('q5').map(([k, v]) => [k, v, k.toLowerCase().startsWith('yes') ? '#10b981' : k.toLowerCase().startsWith('part') ? '#f59e0b' : '#e54b2b']);
  const langBars = tl((r) => r.l, (v) => ({ en: 'English', fr: 'Français', rw: 'Kinyarwanda' }[v] || v)).map(([k, v], idx) => [k, v, ['#17263c', '#0284c7', '#10b981'][idx % 3]]);

  const cm = R.flatMap((r) => [r.a?.q10, r.a?.q9]).filter((x) => x && x.trim()).slice(-8).reverse();

  return dateBarHtml +
    filterBarHtml +
    `<div class=kpis>
      <div class=kpi><b>${n}</b>${cohortFilter === 'new' ? 'New Patient' : cohortFilter === 'returning' ? 'Returning' : 'Total'} Responses</div>
      <div class=kpi><b>${avg}/5</b>Avg Satisfaction</div>
      <div class=kpi><b>${pos}%</b>Satisfied (4–5★)</div>
      <div class=kpi><b>${neg}%</b>Dissatisfied (≤2★)</div>
    </div>` +
    cohortCardHtml +
    chartModeBarHtml +
    cd("<i class='bx bx-trending-down' style='color:#c81e1e'></i> Service Satisfaction Ranking (Lowest / Needs Attention First)", `<p class="hint" style="margin-bottom:8px">Sorted from lowest satisfaction rating to highest in active view.</p>` + (rankHtml || '–')) +
    renderSwitchableBreakdownCard({
      chartKey: 'stats_services',
      title: 'Responses by Visited Service',
      subtitle: 'Top visited hospital departments in the current filter.',
      items: deptBars,
      maxValue: deptBars[0]?.[1] || 1,
      unit: ' reviews',
      defaultMode: statsChartMode,
      centerValue: `${n}`,
      centerLabel: 'Total Visits'
    }) +
    renderSwitchableBreakdownCard({
      chartKey: 'stats_wait',
      title: 'Wait Time Before Seeing Doctor',
      subtitle: 'Distribution of patient wait durations prior to physician consultation.',
      items: waitTimes,
      maxValue: n,
      defaultMode: statsChartMode,
      centerValue: `${n}`,
      centerLabel: 'Responses'
    }) +
    renderSwitchableBreakdownCard({
      chartKey: 'stats_delays',
      title: 'Where Delays Occurred (Delay Hotspots)',
      subtitle: 'Service points where patients reported experiencing delays.',
      items: delayHotspots,
      maxValue: n,
      defaultMode: statsChartMode,
      centerValue: `${delayHotspots.reduce((s, x) => s + x[1], 0)}`,
      centerLabel: 'Delay Reports'
    }) +
    renderSwitchableBreakdownCard({
      chartKey: 'stats_issues',
      title: 'Where Unpleasant Experience Was Reported',
      subtitle: 'Locations flagged by patients for service or attitude issues.',
      items: issueHotspots,
      maxValue: n,
      defaultMode: statsChartMode,
      centerValue: `${issueHotspots.reduce((s, x) => s + x[1], 0)}`,
      centerLabel: 'Issue Reports'
    }) +
    renderSwitchableBreakdownCard({
      chartKey: 'stats_quality',
      title: 'Cleanliness & Reception Quality (Rated Excellent/Good)',
      subtitle: 'Percentage of positive ratings across front-desk, billing, and facility hygiene.',
      items: qualityScores,
      maxValue: 100,
      unit: '%',
      defaultMode: statsChartMode,
      centerValue: `${Math.round((good('q1') + good('q2') + good('q7')) / 3)}%`,
      centerLabel: 'Quality Avg'
    }) +
    renderSwitchableBreakdownCard({
      chartKey: 'stats_doctor',
      title: 'Doctor Care & Attentiveness (Listened Carefully)',
      subtitle: 'Patient feedback on whether doctors listened and explained clearly.',
      items: doctorCare,
      maxValue: n,
      defaultMode: statsChartMode,
      centerValue: `${n}`,
      centerLabel: 'Responses'
    }) +
    renderSwitchableBreakdownCard({
      chartKey: 'stats_languages',
      title: 'Languages Used',
      subtitle: 'Breakdown of survey submissions by language.',
      items: langBars,
      maxValue: n,
      defaultMode: statsChartMode,
      centerValue: `${langBars.length}`,
      centerLabel: 'Languages'
    }) +
    cd('Recent Comments & Improvement Suggestions', cm.map((x) => `<div class=cm>${esc(x)}</div>`).join('') || '–') +
    tools;
}

async function seed() {
  adminLoading = true;
  admin();
  try {
    await apiRequest('/api/admin/demo', 'POST', {});
    await loadAdminData();
  } catch (error) {
    console.error('Could not add demo feedback:', error);
    adminLoading = false;
    adminError = 'Demo feedback could not be added. Please try again.';
    admin();
  }
}

async function unseed() {
  adminLoading = true;
  admin();
  try {
    await apiRequest('/api/admin/demo', 'DELETE');
    await loadAdminData();
  } catch (error) {
    console.error('Could not remove demo feedback:', error);
    adminLoading = false;
    adminError = 'Demo feedback could not be removed. Please try again.';
    admin();
  }
}

async function clearResponses() {
  const ok = await showActionDialog({
    icon: 'bx-trash',
    tone: 'danger',
    badge: 'Destructive Action',
    title: 'Delete All Feedback Responses?',
    description: 'Delete ALL responses? This cannot be undone.',
    confirmLabel: 'Delete all responses',
    confirmIcon: 'bx-trash'
  });
  if (!ok) return;
  adminLoading = true;
  admin();
  try {
    await apiRequest('/api/responses', 'DELETE');
    await loadAdminData();
  } catch (error) {
    console.error('Could not clear feedback:', error);
    adminLoading = false;
    adminError = 'Feedback could not be cleared. Please try again.';
    admin();
  }
}

function buildReportData(type, R, dateStr) {
  let headers = [];
  let rows = [];
  let title = 'DMC Hospital — Patient Feedback';
  let filename = `DMC-Patient-Feedback-${type}-${dateStr}.xlsx`;

  if (type === 'full') {
    title = 'DMC Hospital — Complete Survey Dataset';
    const fullHeaders = [
      'Submission ID',
      'Timestamp (ISO)',
      'Date & Time',
      'Language',
      'Department / Visited Service',
      'Patient Category',
      'Visit Time',
      '1. Reception Experience',
      '2. Cashier Experience',
      '3. Doctor Wait Time',
      '4. Delay Locations',
      '5. Doctor Listened Carefully',
      '6. Unpleasant Experience Locations',
      '7. Cleanliness Rating',
      '8. Overall Satisfaction',
      '8. Score (1-5)',
      '9. Additional Services Requested',
      '10. Suggestions & Comments'
    ];
    headers = fullHeaders;
    rows = R.map((r) => {
      const sScore = r.a?.q8 != null ? 5 - r.a.q8 : '';
      const cat = r.a?.cat === 0 ? 'New Patient' : r.a?.cat === 1 ? 'Returning Patient' : '';
      const timeSlot = r.a?.time != null ? Q.time.o[r.a.time]?.[0] || '' : '';
      const q1 = r.a?.q1 != null ? Q.q1.o[r.a.q1]?.[0] || '' : '';
      const q2 = r.a?.q2 != null ? Q.q2.o[r.a.q2]?.[0] || '' : '';
      const q3 = r.a?.q3 != null ? Q.q3.o[r.a.q3]?.[0] || '' : '';
      const q4 = (r.a?.q4 || []).map((x) => Q.q4.o[x]?.[0]).filter(Boolean).join('; ');
      const q5 = r.a?.q5 != null ? Q.q5.o[r.a.q5]?.[0] || '' : '';
      const q6 = (r.a?.q6 || []).map((x) => Q.q6.o[x]?.[0]).filter(Boolean).join('; ');
      const q7 = r.a?.q7 != null ? Q.q7.o[r.a.q7]?.[0] || '' : '';
      const q8 = r.a?.q8 != null ? Q.q8.o[r.a.q8]?.[0] || '' : '';
      const q9 = (r.a?.q9 || '').replace(/\r?\n/g, ' ');
      const q10 = (r.a?.q10 || '').replace(/\r?\n/g, ' ');
      return [
        r.id || '',
        new Date(r.t).toISOString(),
        new Date(r.t).toLocaleString(),
        r.l || 'en',
        r.dn || '',
        cat,
        timeSlot,
        q1,
        q2,
        q3,
        q4,
        q5,
        q6,
        q7,
        q8,
        sScore,
        q9,
        q10
      ];
    });
  } else if (type === 'departments') {
    title = 'DMC Hospital — Department Performance';
    filename = `DMC-Department-Performance-${dateStr}.xlsx`;
    headers = [
      'Department / Service',
      'Total Reviews',
      'New Patients',
      'Returning Patients',
      'Average Score (1-5)',
      'Satisfied Reviews (4-5 Star)',
      'Satisfaction Rate (%)',
      'Dissatisfied Reviews (1-2 Star)',
      'Dissatisfaction Rate (%)',
      'Delays Reported Count',
      'Delay Incidence (%)',
      'Unpleasant Experience Count',
      'Issue Incidence (%)'
    ];
    const dMap = {};
    R.forEach((r) => {
      const name = r.dn || 'Unknown';
      if (!dMap[name]) dMap[name] = { total: 0, newP: 0, retP: 0, scores: [], delays: 0, issues: 0 };
      const d = dMap[name];
      d.total += 1;
      if (r.a?.cat === 0) d.newP += 1;
      else if (r.a?.cat === 1) d.retP += 1;
      if (r.a?.q8 != null) d.scores.push(5 - r.a.q8);
      if (r.a?.q4?.length && !r.a.q4.includes(Q.q4.o.length - 1)) d.delays += 1;
      if (r.a?.q6?.length && !r.a.q6.includes(Q.q6.o.length - 1)) d.issues += 1;
    });
    rows = Object.entries(dMap).map(([name, d]) => {
      const avg = d.scores.length ? (d.scores.reduce((a, b) => a + b, 0) / d.scores.length).toFixed(2) : 'N/A';
      const satCount = d.scores.filter((s) => s >= 4).length;
      const satPct = d.scores.length ? Math.round((satCount / d.scores.length) * 100) + '%' : 'N/A';
      const disCount = d.scores.filter((s) => s <= 2).length;
      const disPct = d.scores.length ? Math.round((disCount / d.scores.length) * 100) + '%' : 'N/A';
      const delayPct = Math.round((d.delays / d.total) * 100) + '%';
      const issuePct = Math.round((d.issues / d.total) * 100) + '%';
      return [
        name,
        d.total,
        d.newP,
        d.retP,
        avg,
        satCount,
        satPct,
        disCount,
        disPct,
        d.delays,
        delayPct,
        d.issues,
        issuePct
      ];
    }).sort((a, b) => b[1] - a[1]);
  } else if (type === 'patients') {
    title = 'DMC Hospital — Patient Cohort Analytics';
    filename = `DMC-Patient-Cohort-Analytics-${dateStr}.xlsx`;
    headers = [
      'Patient Cohort',
      'Total Reviews',
      'Share of Patient Population (%)',
      'Average Score (1-5)',
      'Satisfied Count (4-5 Star)',
      'Satisfaction Rate (%)',
      'Dissatisfied Count (1-2 Star)',
      'Dissatisfaction Rate (%)',
      'Patients Experiencing Delay (%)',
      'Patients Reporting Attitude Issue (%)'
    ];
    const cohorts = [
      { name: 'New Patients (First-Time)', filter: (r) => r.a?.cat === 0 },
      { name: 'Returning Patients', filter: (r) => r.a?.cat === 1 }
    ];
    rows = cohorts.map(({ name, filter }) => {
      const sub = R.filter(filter);
      const scores = sub.filter((r) => r.a?.q8 != null).map((r) => 5 - r.a.q8);
      const avg = scores.length ? (scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(2) : 'N/A';
      const sat = scores.filter((s) => s >= 4).length;
      const satRate = scores.length ? Math.round((sat / scores.length) * 100) + '%' : 'N/A';
      const dis = scores.filter((s) => s <= 2).length;
      const disRate = scores.length ? Math.round((dis / scores.length) * 100) + '%' : 'N/A';
      const delayCount = sub.filter((r) => r.a?.q4?.length && !r.a.q4.includes(Q.q4.o.length - 1)).length;
      const delayRate = sub.length ? Math.round((delayCount / sub.length) * 100) + '%' : 'N/A';
      const issueCount = sub.filter((r) => r.a?.q6?.length && !r.a.q6.includes(Q.q6.o.length - 1)).length;
      const issueRate = sub.length ? Math.round((issueCount / sub.length) * 100) + '%' : 'N/A';
      return [
        name,
        sub.length,
        Math.round((sub.length / R.length) * 100) + '%',
        avg,
        sat,
        satRate,
        dis,
        disRate,
        delayRate,
        issueRate
      ];
    });
  }

  return {
    headers,
    rows,
    title,
    filename,
    subtitle: `Confidential quality-improvement report | Generated ${dateStr} | ${R.length} feedback submissions`
  };
}

function getReportData(type) {
  if (!['full', 'departments', 'patients'].includes(type)) {
    showNoticeDialog({
      icon: 'bx-error-circle',
      tone: 'warning',
      badge: 'Export Report',
      title: 'Unsupported Report Type',
      description: 'The selected report is not supported.'
    });
    return null;
  }
  const filtered = getFilteredResponses();
  if (!filtered.length) {
    showNoticeDialog({
      icon: 'bx-info-circle',
      tone: 'warning',
      badge: 'No Matching Records',
      title: 'No Records to Export',
      description: `No feedback records available to export for ${getDateFilterLabel()}.`
    });
    return null;
  }
  const dateStr = new Date().toISOString().slice(0, 10);
  const filterLabel = getDateFilterLabel();
  const report = buildReportData(type, filtered, dateStr);
  report.subtitle = `Confidential quality-improvement report | Filter: ${filterLabel} | Generated ${dateStr} | ${filtered.length} feedback submissions`;
  return report;
}

async function recordReportExport(type, format) {
  try {
    await apiRequest('/api/admin/audit', 'POST', { type, format });
  } catch (error) {
    console.error('Could not record the report export:', error);
    adminError = 'The report was downloaded, but its export could not be recorded in the activity log.';
    admin();
  }
}

async function exportExcel(type = 'full') {
  const report = getReportData(type);
  if (!report) return;
  try {
    const logoResponse = await fetch(new URL('logo-optimized.jpg', document.baseURI));
    if (!logoResponse.ok) throw new Error(`Could not load the DMC logo (${logoResponse.status}).`);
    await DMCExcelExport.downloadWorkbook({
      ...report,
      logoBytes: new Uint8Array(await logoResponse.arrayBuffer())
    });
    await recordReportExport(type, 'xlsx');
  } catch (error) {
    console.error('Could not create Excel export:', error);
    await showNoticeDialog({
      icon: 'bx-error-circle',
      tone: 'danger',
      badge: 'Excel Export Failed',
      title: 'Could Not Create Workbook',
      description: 'The Excel workbook could not be created. Check your connection and try again.'
    });
  }
}

/* ---------- PowerPoint (.pptx) Export & Presentation Mode ---------- */

function buildVisualChartSpecs(R, defaultMode = visualChartMode) {
  const n = R.length;
  const s8 = R.filter((r) => r.a?.q8 != null).map((r) => 5 - r.a.q8);
  const avg = s8.length ? (s8.reduce((a, b) => a + b, 0) / s8.length).toFixed(1) : '–';
  const pos = s8.length ? Math.round((s8.filter((x) => x >= 4).length / s8.length) * 100) : 0;
  const neg = s8.length ? Math.round((s8.filter((x) => x <= 2).length / s8.length) * 100) : 0;

  const newCount = R.filter((r) => r.a?.cat === 0).length;
  const retCount = R.filter((r) => r.a?.cat === 1).length;

  const satCounts = [0, 0, 0, 0, 0];
  R.forEach((r) => {
    if (r.a?.q8 != null && r.a.q8 >= 0 && r.a.q8 <= 4) satCounts[r.a.q8] += 1;
  });
  const satItems = [
    { key: '0', label: '5 ★ Very Satisfied', value: satCounts[0], color: '#10b981' },
    { key: '1', label: '4 ★ Satisfied', value: satCounts[1], color: '#34d399' },
    { key: '2', label: '3 ★ Neutral', value: satCounts[2], color: '#f59e0b' },
    { key: '3', label: '2 ★ Dissatisfied', value: satCounts[3], color: '#f97316' },
    { key: '4', label: '1 ★ Very Dissatisfied', value: satCounts[4], color: '#e54b2b' }
  ];

  const cohortItems = [
    { key: '0', label: 'New Patients (First-Time)', value: newCount, color: '#0284c7' },
    { key: '1', label: 'Returning Patients', value: retCount, color: '#f59e0b' }
  ];

  const waitCounts = [0, 0, 0, 0];
  R.forEach((r) => {
    if (r.a?.q3 != null && r.a.q3 >= 0 && r.a.q3 <= 3) waitCounts[r.a.q3] += 1;
  });
  const waitItems = [
    { key: '0', label: 'Under 15 minutes', value: waitCounts[0], color: '#10b981' },
    { key: '1', label: '15–30 minutes', value: waitCounts[1], color: '#0284c7' },
    { key: '2', label: '30–60 minutes', value: waitCounts[2], color: '#f59e0b' },
    { key: '3', label: 'Over 1 hour', value: waitCounts[3], color: '#e54b2b' }
  ];
  const waitTotal = waitCounts.reduce((a, b) => a + b, 0);
  const fastWaitPct = waitTotal ? Math.round(((waitCounts[0] + waitCounts[1]) / waitTotal) * 100) : 0;

  const timeCounts = [0, 0, 0];
  R.forEach((r) => {
    if (r.a?.time != null && r.a.time >= 0 && r.a.time <= 2) timeCounts[r.a.time] += 1;
  });
  const timeItems = [
    { key: '0', label: 'Morning (06:00–12:00)', value: timeCounts[0], color: '#0284c7' },
    { key: '1', label: 'Afternoon (12:00–18:00)', value: timeCounts[1], color: '#8b5cf6' },
    { key: '2', label: 'Evening / Night', value: timeCounts[2], color: '#17263c' }
  ];

  const docCounts = [0, 0, 0];
  R.forEach((r) => {
    if (r.a?.q5 != null && r.a.q5 >= 0 && r.a.q5 <= 2) docCounts[r.a.q5] += 1;
  });
  const docItems = [
    { key: '0', label: 'Yes, completely', value: docCounts[0], color: '#10b981' },
    { key: '1', label: 'Partially', value: docCounts[1], color: '#f59e0b' },
    { key: '2', label: 'No', value: docCounts[2], color: '#e54b2b' }
  ];
  const docTotal = docCounts.reduce((a, b) => a + b, 0);
  const docFullPct = docTotal ? Math.round((docCounts[0] / docTotal) * 100) : 0;

  const tl = (f, lb) => {
    const m = {};
    R.forEach((r) => [].concat(f(r)).forEach((x) => {
      if (x != null && x !== '') m[x] = (m[x] || 0) + 1;
    }));
    return Object.entries(m).map(([k, v]) => [lb ? lb(k) : k, v]).sort((a, b) => b[1] - a[1]);
  };
  const q = (k, ex) => tl((r) => r.a?.[k], (v) => Q[k].o[+v]?.[0] || v).filter((e) => !ex || e[0] !== Q[k].o[Q[k].o.length - 1][0]);
  const good = (k) => {
    const v = R.filter((r) => r.a?.[k] != null);
    return v.length ? Math.round((v.filter((r) => r.a[k] <= 1).length / v.length) * 100) : 0;
  };

  const deptItems = tl((r) => r.dn).slice(0, 8).map(([label, value], idx) => ({
    key: label,
    label,
    value,
    color: CHART_PALETTE[idx % CHART_PALETTE.length]
  }));

  const delayItems = q('q4', 1).map(([label, value], idx) => ({
    key: label,
    label,
    value,
    color: ['#e54b2b', '#dc2626', '#ea580c', '#d97706', '#f59e0b', '#b91c1c'][idx % 6]
  }));
  const delayCount = R.filter((r) => r.a?.q4?.length && !r.a.q4.includes(Q.q4.o.length - 1)).length;
  const delayRate = n ? Math.round((delayCount / n) * 100) : 0;

  const issueItems = q('q6', 1).map(([label, value], idx) => ({
    key: label,
    label,
    value,
    color: ['#ea580c', '#e54b2b', '#f59e0b', '#dc2626', '#d97706', '#9a3412'][idx % 6]
  }));
  const issueCount = R.filter((r) => r.a?.q6?.length && !r.a.q6.includes(Q.q6.o.length - 1)).length;
  const issueRate = n ? Math.round((issueCount / n) * 100) : 0;

  const q1Good = good('q1');
  const q2Good = good('q2');
  const q7Good = good('q7');
  const avgQuality = Math.round((q1Good + q2Good + q7Good) / 3);
  const qualityItems = [
    { key: 'Reception Staff Care', label: 'Reception Staff Care', value: q1Good, color: '#059669' },
    { key: 'Cashier & Billing Experience', label: 'Cashier & Billing Experience', value: q2Good, color: '#0284c7' },
    { key: 'Hospital Cleanliness Rating', label: 'Hospital Cleanliness Rating', value: q7Good, color: '#10b981' }
  ];

  const langItems = tl((r) => r.l, (v) => ({ en: 'English', fr: 'Français', rw: 'Kinyarwanda' }[v] || v)).map(([label, value], idx) => ({
    key: label,
    label,
    value,
    color: ['#17263c', '#0284c7', '#10b981'][idx % 3]
  }));

  return {
    n,
    avg,
    pos,
    neg,
    newCount,
    retCount,
    fastWaitPct,
    docFullPct,
    delayRate,
    issueRate,
    avgQuality,
    charts: {
      satisfaction: {
        chartKey: 'satisfaction',
        title: 'Overall Satisfaction Spectrum',
        subtitle: 'Distribution of 1 to 5 star patient ratings',
        chartType: getEffectiveChartMode('satisfaction', defaultMode),
        items: satItems,
        centerValue: `${avg}/5`,
        centerLabel: 'Avg Score'
      },
      cohorts: {
        chartKey: 'cohorts',
        title: 'Patient Cohort Ratio',
        subtitle: 'First-time visitors vs returning patients',
        chartType: getEffectiveChartMode('cohorts', defaultMode),
        items: cohortItems,
        centerValue: `${n}`,
        centerLabel: 'Total Visits'
      },
      wait: {
        chartKey: 'wait',
        title: 'Doctor Wait Time & Delays',
        subtitle: 'Duration waited prior to seeing a physician',
        chartType: getEffectiveChartMode('wait', defaultMode),
        items: waitItems,
        centerValue: `${fastWaitPct}%`,
        centerLabel: 'Under 30m'
      },
      times: {
        chartKey: 'times',
        title: 'Visit Time Distribution',
        subtitle: 'Feedback volume by hospital shift',
        chartType: getEffectiveChartMode('times', defaultMode),
        items: timeItems,
        centerValue: `${n}`,
        centerLabel: 'Total Visits'
      },
      doctor: {
        chartKey: 'doctor',
        title: 'Doctor Care & Attentiveness',
        subtitle: 'Did the doctor listen carefully and explain clearly?',
        chartType: getEffectiveChartMode('doctor', defaultMode),
        items: docItems,
        centerValue: `${docFullPct}%`,
        centerLabel: 'Full Care'
      },
      services: {
        chartKey: 'services',
        title: 'Responses by Visited Service',
        subtitle: 'Top visited hospital departments',
        chartType: getEffectiveChartMode('services', defaultMode),
        items: deptItems,
        centerValue: `${deptItems.length}`,
        centerLabel: 'Services'
      },
      delay_hotspots: {
        chartKey: 'delay_hotspots',
        title: 'Operational Delay Hotspots',
        subtitle: 'Service points where patients reported delays',
        chartType: getEffectiveChartMode('delay_hotspots', defaultMode),
        items: delayItems.length ? delayItems : [{ label: 'No Delays Reported', value: n, color: '#10b981' }],
        centerValue: `${delayRate}%`,
        centerLabel: 'Delay Rate'
      },
      issue_hotspots: {
        chartKey: 'issue_hotspots',
        title: 'Unpleasant Experience Hotspots',
        subtitle: 'Locations flagged for service or attitude issues',
        chartType: getEffectiveChartMode('issue_hotspots', defaultMode),
        items: issueItems.length ? issueItems : [{ label: 'No Issues Reported', value: n, color: '#10b981' }],
        centerValue: `${issueRate}%`,
        centerLabel: 'Issue Rate'
      },
      quality_benchmark: {
        chartKey: 'quality_benchmark',
        title: 'Facility & Front-Desk Quality Benchmark',
        subtitle: 'Percentage rated Excellent or Good (%)',
        chartType: getEffectiveChartMode('quality_benchmark', defaultMode),
        items: qualityItems,
        unit: '%',
        maxValue: 100,
        centerValue: `${avgQuality}%`,
        centerLabel: 'Quality Avg'
      },
      languages: {
        chartKey: 'languages',
        title: 'Survey Languages Used',
        subtitle: 'Submissions by patient language preference',
        chartType: getEffectiveChartMode('languages', defaultMode),
        items: langItems,
        centerValue: `${langItems.length}`,
        centerLabel: 'Languages'
      }
    }
  };
}

function buildPptxReportData(type, R, dateStr) {
  const activeMode = tab === 'stats' ? statsChartMode : visualChartMode;
  const specs = buildVisualChartSpecs(R, activeMode);
  const cohortLabel = cohortFilter === 'new' ? 'New Patients' : cohortFilter === 'returning' ? 'Returning Patients' : `${specs.newCount} New • ${specs.retCount} Returning`;

  const kpis = [
    { label: 'Total Feedback', value: String(specs.n), sub: cohortLabel, color: '#17263c' },
    { label: 'Avg Satisfaction', value: `${specs.avg} / 5`, sub: `${specs.pos}% Positive (4-5★)`, color: '#10b981' },
    { label: 'Dissatisfied Rate', value: `${specs.neg}%`, sub: 'Rated 1-2★', color: '#e54b2b' },
    { label: 'Delay Incidence', value: `${specs.delayRate}%`, sub: `${specs.docFullPct}% Full Doctor Care`, color: '#f59e0b' }
  ];

  const overviewCharts = [specs.charts.satisfaction, specs.charts.cohorts];

  const chartSlides = [
    {
      title: 'Doctor Wait Times & Clinical Care Quality',
      subtitle: `${specs.fastWaitPct}% seen under 30m • ${specs.docFullPct}% full doctor attentiveness`,
      charts: [specs.charts.wait, specs.charts.doctor]
    },
    {
      title: 'Visited Service Volume & Operational Delay Hotspots',
      subtitle: 'Comparative department volume and reported delay bottlenecks',
      charts: [specs.charts.services, specs.charts.delay_hotspots]
    },
    {
      title: 'Service Issue Hotspots & Facility Quality Benchmarks',
      subtitle: 'Reported unpleasant experience locations and front-desk/cleanliness ratings',
      charts: [specs.charts.issue_hotspots, specs.charts.quality_benchmark]
    },
    {
      title: 'Visit Shift Distribution & Survey Languages',
      subtitle: 'Patient arrival shift breakdown and language preferences',
      charts: [specs.charts.times, specs.charts.languages]
    }
  ];

  let title = 'DMC Hospital — Visual Analytics & Executive Presentation';
  let filename = `DMC-Visual-Analytics-Presentation-${dateStr}.pptx`;
  let headers = [];
  let rows = [];

  const formatDeptTableForPptx = (deptData) => ({
    headers: [
      'Department / Service',
      'Reviews',
      'New',
      'Returning',
      'Avg Score',
      'Satisfied (%)',
      'Dissatisfied (%)',
      'Delay Rate (%)',
      'Issue Rate (%)'
    ],
    rows: deptData.rows.map((r) => [r[0], r[1], r[2], r[3], r[4], r[6], r[8], r[10], r[12]])
  });

  if (type === 'full') {
    const base = buildReportData('full', R, dateStr);
    title = 'DMC Hospital — Complete Survey Dataset & Visual Report';
    filename = `DMC-Complete-Survey-Presentation-${dateStr}.pptx`;
    headers = [
      'Date & Time',
      'Department / Service',
      'Patient Cohort',
      'Wait Time',
      'Doctor Care',
      'Cleanliness',
      'Satisfaction',
      'Score',
      'Comments'
    ];
    rows = base.rows.map((r) => [r[2], r[4], r[5], r[9], r[11], r[13], r[14], r[15], r[17] || r[16] || '']);
  } else if (type === 'departments') {
    const base = buildReportData('departments', R, dateStr);
    const formatted = formatDeptTableForPptx(base);
    title = 'DMC Hospital — Department Performance & Visual Report';
    filename = `DMC-Department-Performance-${dateStr}.pptx`;
    headers = formatted.headers;
    rows = formatted.rows;
  } else if (type === 'patients') {
    const base = buildReportData('patients', R, dateStr);
    title = 'DMC Hospital — Patient Cohort Analytics & Visual Report';
    filename = `DMC-Patient-Cohort-Analytics-${dateStr}.pptx`;
    headers = [
      'Patient Cohort',
      'Reviews',
      'Population Share',
      'Avg Score',
      'Satisfied (%)',
      'Dissatisfied (%)',
      'Delay Rate (%)',
      'Issue Rate (%)'
    ];
    rows = base.rows.map((r) => [r[0], r[1], r[2], r[3], r[5], r[7], r[8], r[9]]);
  } else {
    const deptTable = buildReportData('departments', R, dateStr);
    const formatted = formatDeptTableForPptx(deptTable);
    headers = formatted.headers;
    rows = formatted.rows;
  }

  return {
    title,
    filename,
    subtitle: `Confidential executive presentation | Generated ${dateStr} | ${R.length} feedback submissions`,
    kpis,
    overviewCharts,
    chartSlides,
    headers,
    rows
  };
}

function getPptxReportData(type = 'visuals') {
  if (!['visuals', 'executive', 'full', 'departments', 'patients'].includes(type)) {
    showNoticeDialog({
      icon: 'bx-error-circle',
      tone: 'warning',
      badge: 'Export Presentation',
      title: 'Unsupported Presentation Type',
      description: 'The selected presentation report is not supported.'
    });
    return null;
  }
  const dateFiltered = getFilteredResponses();
  const R = cohortFilter === 'new'
    ? dateFiltered.filter((r) => r.a?.cat === 0)
    : cohortFilter === 'returning'
      ? dateFiltered.filter((r) => r.a?.cat === 1)
      : dateFiltered;

  if (!R.length) {
    showNoticeDialog({
      icon: 'bx-info-circle',
      tone: 'warning',
      badge: 'No Matching Records',
      title: 'No Records to Export',
      description: `No feedback records available to export for ${getDateFilterLabel()}.`
    });
    return null;
  }
  const dateStr = new Date().toISOString().slice(0, 10);
  const filterLabel = getDateFilterLabel();
  const cohortText = cohortFilter === 'all' ? 'All Cohorts' : cohortFilter === 'new' ? 'New Patients' : 'Returning Patients';
  const report = buildPptxReportData(type, R, dateStr);
  report.subtitle = `Confidential executive presentation | Filter: ${filterLabel} (${cohortText}) | Generated ${dateStr} | ${R.length} submissions`;
  return report;
}

async function exportPptx(type = 'visuals') {
  const report = getPptxReportData(type);
  if (!report) return;
  try {
    const logoResponse = await fetch(new URL('logo-optimized.jpg', document.baseURI));
    if (!logoResponse.ok) throw new Error(`Could not load the DMC logo (${logoResponse.status}).`);
    await DMCPptxExport.downloadPresentation({
      ...report,
      logoBytes: new Uint8Array(await logoResponse.arrayBuffer())
    });
    await recordReportExport(type, 'pptx');
  } catch (error) {
    console.error('Could not create PowerPoint export:', error);
    await showNoticeDialog({
      icon: 'bx-error-circle',
      tone: 'danger',
      badge: 'PowerPoint Export Failed',
      title: 'Could Not Create Presentation',
      description: 'The PowerPoint presentation could not be created. Check your connection and try again.'
    });
  }
}

function renderPresentationChartCard(spec) {
  return renderLargeVisualDonut({
    chartKey: spec.chartKey,
    title: spec.title,
    subtitle: spec.subtitle,
    items: spec.items,
    centerValue: spec.centerValue,
    centerLabel: spec.centerLabel,
    defaultMode: visualChartMode
  });
}

function renderPresentationMode() {
  const dateFiltered = getFilteredResponses();
  const R = cohortFilter === 'new'
    ? dateFiltered.filter((r) => r.a?.cat === 0)
    : cohortFilter === 'returning'
      ? dateFiltered.filter((r) => r.a?.cat === 1)
      : dateFiltered;

  const dateLabel = getDateFilterLabel();
  const specs = buildVisualChartSpecs(R, visualChartMode);
  const deptReport = buildReportData('departments', R.length ? R : feedbackResponses, new Date().toISOString().slice(0, 10));
  const comments = R.filter((r) => (r.a?.q10 && r.a.q10.trim()) || (r.a?.q9 && r.a.q9.trim())).slice(-6).reverse();

  const slides = [
    {
      title: 'Executive KPI & Cohort Overview',
      subtitle: `${esc(dateLabel)} • ${specs.n} Patient Feedback Submissions`,
      badge: 'Slide 1 • Executive Summary',
      body: `<div class="pres-kpi-grid">
        <div class="pres-kpi-card">
          <span class="pres-kpi-lbl">Total Submissions</span>
          <strong class="pres-kpi-val">${specs.n}</strong>
          <span class="pres-kpi-sub">${specs.newCount} New • ${specs.retCount} Returning</span>
        </div>
        <div class="pres-kpi-card accent-green">
          <span class="pres-kpi-lbl">Average Satisfaction</span>
          <strong class="pres-kpi-val">${specs.avg} / 5</strong>
          <span class="pres-kpi-sub">${specs.pos}% Positive (4–5★)</span>
        </div>
        <div class="pres-kpi-card accent-red">
          <span class="pres-kpi-lbl">Dissatisfaction Rate</span>
          <strong class="pres-kpi-val">${specs.neg}%</strong>
          <span class="pres-kpi-sub">Rated 1–2★ overall</span>
        </div>
        <div class="pres-kpi-card accent-amber">
          <span class="pres-kpi-lbl">Delay &amp; Care Index</span>
          <strong class="pres-kpi-val">${specs.delayRate}%</strong>
          <span class="pres-kpi-sub">${specs.docFullPct}% Full Doctor Care</span>
        </div>
      </div>
      <div class="big-donut-grid pres-chart-pair">
        ${renderPresentationChartCard(specs.charts.satisfaction)}
        ${renderPresentationChartCard(specs.charts.cohorts)}
      </div>`
    },
    {
      title: 'Overall Satisfaction & Patient Cohort Visuals',
      subtitle: 'Interactive Donut & Bar representations of overall hospital ratings and visitor loyalty',
      badge: 'Slide 2 • Satisfaction & Cohorts',
      body: `<div class="big-donut-grid pres-chart-pair">
        ${renderPresentationChartCard(specs.charts.satisfaction)}
        ${renderPresentationChartCard(specs.charts.cohorts)}
      </div>`
    },
    {
      title: 'Doctor Wait Time & Clinical Care Attentiveness',
      subtitle: `${specs.fastWaitPct}% seen within 30 minutes • ${specs.docFullPct}% reported complete physician attentiveness`,
      badge: 'Slide 3 • Clinical Experience',
      body: `<div class="big-donut-grid pres-chart-pair">
        ${renderPresentationChartCard(specs.charts.wait)}
        ${renderPresentationChartCard(specs.charts.doctor)}
      </div>`
    },
    {
      title: 'Visited Services Volume & Operational Delay Hotspots',
      subtitle: 'Department traffic distribution alongside patient-reported delay bottlenecks',
      badge: 'Slide 4 • Service & Bottlenecks',
      body: `<div class="big-donut-grid pres-chart-pair">
        ${renderPresentationChartCard(specs.charts.services)}
        ${renderPresentationChartCard(specs.charts.delay_hotspots)}
      </div>`
    },
    {
      title: 'Facility Quality Benchmarks & Shift Distribution',
      subtitle: `Front-desk, cashier, and cleanliness ratings (${specs.avgQuality}% avg) vs arrival time shifts`,
      badge: 'Slide 5 • Facility Quality & Shifts',
      body: `<div class="big-donut-grid pres-chart-pair">
        ${renderPresentationChartCard(specs.charts.quality_benchmark)}
        ${renderPresentationChartCard(specs.charts.times)}
      </div>`
    },
    {
      title: 'Department Performance Leaderboard',
      subtitle: 'Comparative volume, cohort split, average score, satisfaction rate, and delay incidence',
      badge: 'Slide 6 • Department Matrix',
      body: `<div class="dept-table-wrap pres-table-wrap">
        <table class="dept-table">
          <thead>
            <tr>
              <th>Rank</th>
              <th>Department / Service</th>
              <th>Reviews</th>
              <th>New</th>
              <th>Returning</th>
              <th>Avg Score</th>
              <th>Satisfied</th>
              <th>Dissatisfied</th>
              <th>Delay Rate</th>
              <th>Issue Rate</th>
            </tr>
          </thead>
          <tbody>
            ${deptReport.rows.slice(0, 10).map((r, i) => `<tr>
              <td><b>#${i + 1}</b></td>
              <td><b>${esc(r[0])}</b></td>
              <td><b>${r[1]}</b></td>
              <td><span class="cohort-badge new">${r[2]}</span></td>
              <td><span class="cohort-badge ret">${r[3]}</span></td>
              <td><span class="badge-score ${parseFloat(r[4]) < 3 ? 'badge-low' : parseFloat(r[4]) >= 4 ? 'badge-high' : 'badge-mid'}">${esc(r[4])} / 5</span></td>
              <td style="color:#03543f;font-weight:700">${esc(r[6])}</td>
              <td style="color:#c81e1e;font-weight:700">${esc(r[8])}</td>
              <td>${esc(r[10])}</td>
              <td>${esc(r[12])}</td>
            </tr>`).join('') || '<tr><td colspan="10" style="text-align:center;padding:24px">No department records in current filter.</td></tr>'}
          </tbody>
        </table>
      </div>`
    },
    {
      title: 'Voice of the Patient — Verbatim Feedback & Languages',
      subtitle: 'Recent patient improvement suggestions, requested services, and survey languages',
      badge: 'Slide 7 • Patient Voice',
      body: `<div class="big-donut-grid pres-chart-pair">
        ${renderPresentationChartCard(specs.charts.languages)}
        <div class="big-donut-card pres-comments-card">
          <div class="big-donut-header">
            <div class="big-donut-header-left">
              <h4><i class='bx bx-message-square-Detail'></i> Recent Patient Comments &amp; Suggestions</h4>
              <p class="hint">Direct verbatim feedback from recent submissions</p>
            </div>
          </div>
          <div class="pres-comments-list">
            ${comments.length ? comments.map((r) => `<div class="pres-comment-item">
              <div class="pres-comment-meta">
                <b>${esc(r.dn || 'General Service')}</b>
                <span>${new Date(r.t).toLocaleDateString()} • ${r.a?.q8 != null ? (5 - r.a.q8) + '★' : ''}</span>
              </div>
              <p>${esc(r.a?.q10 || r.a?.q9 || '')}</p>
            </div>`).join('') : '<p class="hint">No verbatim comments recorded in this filter range.</p>'}
          </div>
        </div>
      </div>`
    }
  ];

  const totalSlides = slides.length;
  const activeIdx = ((presentationSlideIndex % totalSlides) + totalSlides) % totalSlides;
  const currentSlide = slides[activeIdx];

  return `<div class="pres-deck-wrap" role="region" aria-label="Executive Presentation Mode">
    <div class="pres-topbar">
      <div class="pres-brand">
        <img src="logo.svg" alt="DMC" width="120" height="35">
        <div>
          <span class="pres-badge"><i class='bx bx-tv'></i> PRESENTATION MODE</span>
          <h3>DMC Hospital Executive Deck</h3>
        </div>
      </div>
      <div class="pres-controls">
        <div class="filter-pills" role="group" aria-label="Presentation time filter">
          <button type="button" class="filter-pill ${adminDateFilter === 'all' ? 'active' : ''}" onclick="setDateFilter('all')">All Time</button>
          <button type="button" class="filter-pill ${adminDateFilter === '7d' ? 'active' : ''}" onclick="setDateFilter('7d')">7D</button>
          <button type="button" class="filter-pill ${adminDateFilter === '30d' ? 'active' : ''}" onclick="setDateFilter('30d')">30D</button>
        </div>
        <div class="filter-pills" role="group" aria-label="Presentation cohort filter">
          <button type="button" class="filter-pill ${cohortFilter === 'all' ? 'active' : ''}" onclick="cohortFilter='all';admin()">All</button>
          <button type="button" class="filter-pill ${cohortFilter === 'new' ? 'active' : ''}" onclick="cohortFilter='new';admin()">New</button>
          <button type="button" class="filter-pill ${cohortFilter === 'returning' ? 'active' : ''}" onclick="cohortFilter='returning';admin()">Returning</button>
        </div>
        <div class="filter-pills" role="group" aria-label="Presentation chart style">
          <button type="button" class="filter-pill ${visualChartMode === 'donut' ? 'active' : ''}" onclick="setVisualChartMode('donut')"><i class='bx bx-pie-chart-alt-2'></i> Donuts</button>
          <button type="button" class="filter-pill ${visualChartMode === 'bar' ? 'active' : ''}" onclick="setVisualChartMode('bar')"><i class='bx bx-bar-chart-alt-2'></i> Bars</button>
        </div>
        <button type="button" class="adm-btn ${presentationAutoplayTimer ? 'primary' : ''}" onclick="togglePresentationAutoplay(${totalSlides})">
          <i class='bx ${presentationAutoplayTimer ? 'bx-pause' : 'bx-play'}'></i> ${presentationAutoplayTimer ? 'Pause' : 'Auto-Play'}
        </button>
        <button type="button" class="adm-btn" onclick="togglePresentationFullscreen()"><i class='bx bx-fullscreen'></i> Fullscreen</button>
        <button type="button" class="adm-btn primary" onclick="exportPptx('visuals')"><i class='bx bx-slideshow'></i> Export PPTX</button>
        <button type="button" class="adm-btn danger" onclick="closePresentationMode()"><i class='bx bx-exit'></i> Exit</button>
      </div>
    </div>

    <div class="pres-stage">
      <div class="pres-slide-header">
        <div>
          <span class="pres-slide-pill">${currentSlide.badge}</span>
          <h2>${currentSlide.title}</h2>
          <p class="hint">${currentSlide.subtitle}</p>
        </div>
        <div class="pres-slide-counter">
          Slide <b>${activeIdx + 1}</b> of <b>${totalSlides}</b>
        </div>
      </div>
      <div class="pres-slide-body">
        ${R.length ? currentSlide.body : `<div class="card" style="text-align:center;padding:48px"><p class="hint">No feedback responses match the selected filter (${esc(dateLabel)}).</p><button class="adm-btn primary" onclick="setDateFilter('all');cohortFilter='all';admin()">Reset Filters</button></div>`}
      </div>
    </div>

    <div class="pres-footer">
      <button type="button" class="adm-btn" onclick="prevPresentationSlide(${totalSlides})"><i class='bx bx-chevron-left'></i> Previous Slide</button>
      <div class="pres-dots" role="tablist" aria-label="Presentation slides">
        ${slides.map((s, idx) => `<button type="button" class="pres-dot ${idx === activeIdx ? 'active' : ''}" onclick="goToPresentationSlide(${idx})" title="${esc(s.title)}" aria-label="Slide ${idx + 1}: ${esc(s.title)}">${idx + 1}</button>`).join('')}
      </div>
      <button type="button" class="adm-btn primary" onclick="nextPresentationSlide(${totalSlides})">Next Slide <i class='bx bx-chevron-right'></i></button>
    </div>
  </div>`;
}

addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && langMenuOpen) {
    closeLangMenu();
  }
  if (!presentationModeActive) return;
  if (event.key === 'ArrowRight') {
    event.preventDefault();
    nextPresentationSlide(7);
  } else if (event.key === 'ArrowLeft') {
    event.preventDefault();
    prevPresentationSlide(7);
  } else if (event.key === 'Escape') {
    closePresentationMode();
  }
});

addEventListener('click', (event) => {
  if (!langMenuOpen) return;
  const target = event && event.target;
  if (target && typeof target.closest === 'function' && target.closest('#lang-picker')) return;
  closeLangMenu();
});

/* ---------- Inactivity Scroll Prompt / Scroll Chevron ---------- */
const SCROLL_PROMPT_IDLE_MS = 3500;
const SCROLL_PROMPT_SELECT_MS = 2200;
let scrollPromptTimer = null;
let scrollPromptEl = null;
let scrollPromptMode = null; // null | 'intro' | 'survey'
let scrollPromptVisible = false;
let scrollPromptListenersBound = false;

function getScrollViewportHeight() {
  if (typeof window !== 'undefined' && typeof window.innerHeight === 'number' && window.innerHeight > 0) {
    return window.innerHeight;
  }
  if (document && document.documentElement && typeof document.documentElement.clientHeight === 'number') {
    return document.documentElement.clientHeight;
  }
  return 0;
}

function getScrollTop() {
  if (typeof window !== 'undefined' && typeof window.scrollY === 'number') return window.scrollY;
  if (document && document.documentElement && typeof document.documentElement.scrollTop === 'number') {
    return document.documentElement.scrollTop;
  }
  return 0;
}

function getScrollTargetEl() {
  const app = $('app');
  if (!app || typeof app.querySelector !== 'function') return null;
  if (scrollPromptMode === 'intro') {
    return $('start-survey') || app.querySelector('.btn');
  }
  if (scrollPromptMode === 'survey') {
    return app.querySelector('.btn');
  }
  return null;
}

function needsScrollForAction() {
  if (!scrollPromptMode || location.hash === '#admin') return false;
  const vh = getScrollViewportHeight();
  if (!vh) return false;
  const target = getScrollTargetEl();
  if (target && typeof target.getBoundingClientRect === 'function') {
    const rect = target.getBoundingClientRect();
    return rect.bottom > vh - 8;
  }
  const docEl = document && document.documentElement;
  if (docEl && typeof docEl.scrollHeight === 'number') {
    return docEl.scrollHeight - (getScrollTop() + vh) > 48;
  }
  return false;
}

function getScrollPromptText() {
  if (scrollPromptMode === 'intro') return g(U.scrollToStart);
  const f = flow();
  const st = f[i];
  const target = getScrollTargetEl();
  if (target) {
    const q = Q[st];
    if (q && q.t === 'm' && !(S.a[st] || []).length) {
      return g(U.scrollForMore);
    }
    return i === f.length - 1 ? g(U.scrollToSubmit) : g(U.scrollToNext);
  }
  return g(U.scrollForMore);
}

function getScrollPromptEl() {
  if (scrollPromptEl) return scrollPromptEl;
  const existing = $('scroll-prompt');
  if (existing) {
    scrollPromptEl = existing;
    return scrollPromptEl;
  }
  if (!document || typeof document.createElement !== 'function' || !document.body) return null;
  const btn = document.createElement('button');
  btn.id = 'scroll-prompt';
  btn.type = 'button';
  btn.classList.add('scroll-prompt');
  btn.setAttribute('hidden', '');
  btn.hidden = true;
  if (typeof btn.addEventListener === 'function') {
    btn.addEventListener('click', scrollToNextAction);
  } else {
    btn.setAttribute('onclick', 'scrollToNextAction()');
  }
  document.body.appendChild(btn);
  scrollPromptEl = btn;
  return scrollPromptEl;
}

function hideScrollPrompt() {
  scrollPromptVisible = false;
  if (!scrollPromptEl) return;
  scrollPromptEl.classList.remove('is-visible');
  scrollPromptEl.setAttribute('hidden', '');
  scrollPromptEl.hidden = true;
}

function showScrollPrompt() {
  if (!needsScrollForAction()) {
    hideScrollPrompt();
    return;
  }
  const el = getScrollPromptEl();
  if (!el) return;
  const label = getScrollPromptText();
  const chevronsSvg = '<svg class="scroll-prompt-chevrons" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="7 6 12 11 17 6"/><polyline points="7 13 12 18 17 13"/></svg>';
  el.innerHTML = `<span class="scroll-prompt-label">${esc(label)}</span><span class="scroll-prompt-badge" aria-hidden="true">${chevronsSvg}</span>`;
  el.setAttribute('aria-label', label);
  el.hidden = false;
  if (typeof el.removeAttribute === 'function') el.removeAttribute('hidden');
  el.classList.add('is-visible');
  scrollPromptVisible = true;
}

function scrollToNextAction() {
  hideScrollPrompt();
  if (scrollPromptTimer !== null) {
    clearTimeout(scrollPromptTimer);
    scrollPromptTimer = null;
  }
  const target = getScrollTargetEl();
  if (target && typeof target.scrollIntoView === 'function') {
    target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    return;
  }
  const vh = getScrollViewportHeight();
  const step = Math.max(240, Math.round(vh * 0.72));
  if (typeof window !== 'undefined' && typeof window.scrollBy === 'function') {
    window.scrollBy({ top: step, behavior: 'smooth' });
  } else if (typeof scrollTo === 'function') {
    scrollTo(0, getScrollTop() + step);
  }
}

function bindScrollPromptListeners() {
  if (scrollPromptListenersBound) return;
  scrollPromptListenersBound = true;
  const onScrollOrResize = () => {
    if (!scrollPromptMode) return;
    if (scrollPromptVisible) hideScrollPrompt();
    if (scrollPromptTimer !== null) {
      clearTimeout(scrollPromptTimer);
      scrollPromptTimer = null;
    }
    if (needsScrollForAction()) {
      scrollPromptTimer = setTimeout(() => {
        scrollPromptTimer = null;
        showScrollPrompt();
      }, SCROLL_PROMPT_IDLE_MS);
    }
  };
  addEventListener('scroll', onScrollOrResize, { passive: true });
  addEventListener('resize', onScrollOrResize, { passive: true });
}

function scheduleScrollPrompt(mode, delayMs = SCROLL_PROMPT_IDLE_MS) {
  if (scrollPromptTimer !== null) {
    clearTimeout(scrollPromptTimer);
    scrollPromptTimer = null;
  }
  hideScrollPrompt();
  scrollPromptMode = mode;
  if (!getScrollViewportHeight()) return;
  bindScrollPromptListeners();
  if (!needsScrollForAction()) return;
  scrollPromptTimer = setTimeout(() => {
    scrollPromptTimer = null;
    showScrollPrompt();
  }, delayMs);
}

function teardownScrollPrompt() {
  scrollPromptMode = null;
  if (scrollPromptTimer !== null) {
    clearTimeout(scrollPromptTimer);
    scrollPromptTimer = null;
  }
  hideScrollPrompt();
}

/* ---------- Network Connectivity (No Internet / Back Online Alerts) ---------- */
let networkState = 'online'; // 'online' | 'offline' | 'restored'
let networkWasOffline = false;
let networkOnlineTimer = null;
let networkBannerEl = null;
let networkChecking = false;

function isAppOffline() {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

function getNetworkBannerEl() {
  if (networkBannerEl) return networkBannerEl;
  const existing = $('network-banner');
  if (existing) {
    networkBannerEl = existing;
    return networkBannerEl;
  }
  if (!document || typeof document.createElement !== 'function' || !document.body) return null;
  const el = document.createElement('div');
  el.id = 'network-banner';
  el.classList.add('net-banner');
  el.setAttribute('hidden', '');
  el.hidden = true;
  document.body.appendChild(el);
  networkBannerEl = el;
  return networkBannerEl;
}

function renderNetworkBanner() {
  if (networkState === 'online') {
    if (!networkBannerEl) return;
    networkBannerEl.classList.remove('is-visible');
    networkBannerEl.classList.remove('is-offline');
    networkBannerEl.classList.remove('is-online');
    networkBannerEl.setAttribute('hidden', '');
    networkBannerEl.hidden = true;
    networkBannerEl.innerHTML = '';
    return;
  }
  const el = getNetworkBannerEl();
  if (!el) return;
  const isOffline = networkState === 'offline';
  const isAdminRoute = location.hash === '#admin';
  const title = isOffline ? g(U.offlineTitle) : g(U.onlineTitle);
  const body = isOffline
    ? (isAdminRoute ? g(U.offlineAdminBody) : g(U.offlineBody))
    : g(U.onlineBody);

  el.hidden = false;
  if (typeof el.removeAttribute === 'function') el.removeAttribute('hidden');
  el.setAttribute('role', isOffline ? 'alert' : 'status');
  el.setAttribute('aria-live', isOffline ? 'assertive' : 'polite');
  el.classList.remove(isOffline ? 'is-online' : 'is-offline');
  el.classList.add(isOffline ? 'is-offline' : 'is-online');
  el.classList.add('is-visible');

  const iconOffline = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="2" y1="2" x2="22" y2="22"/><path d="M8.5 16.5a5 5 0 0 1 7 0"/><path d="M2 8.82a15 15 0 0 1 4.17-2.65"/><path d="M10.66 5c4.01-.36 8.14.9 11.34 3.76"/><path d="M16.85 11.25a10 10 0 0 1 2.22 1.68"/><path d="M5 13a10 10 0 0 1 5.24-2.76"/><line x1="12" y1="20" x2="12.01" y2="20"/></svg>';
  const iconOnline = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.55a11 11 0 0 1 14.08 0"/><path d="M1.42 9a16 16 0 0 1 21.16 0"/><path d="M8.53 16.11a6 6 0 0 1 6.95 0"/><line x1="12" y1="20" x2="12.01" y2="20"/></svg>';
  const iconRetry = '<svg class="net-retry-svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/></svg>';
  const iconClose = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';

  el.innerHTML = isOffline
    ? `<div class="net-banner-inner">
        <span class="net-banner-icon" aria-hidden="true">${iconOffline}</span>
        <div class="net-banner-copy">
          <strong>${esc(title)}</strong>
          <span>${esc(body)}</span>
        </div>
        <button type="button" class="net-banner-btn${networkChecking ? ' is-checking' : ''}" onclick="checkNetworkConnection()" ${networkChecking ? 'disabled' : ''}>
          ${iconRetry}
          <span>${esc(networkChecking ? g(U.offlineChecking) : g(U.offlineRetry))}</span>
        </button>
      </div>`
    : `<div class="net-banner-inner">
        <span class="net-banner-icon" aria-hidden="true">${iconOnline}</span>
        <div class="net-banner-copy">
          <strong>${esc(title)}</strong>
          <span>${esc(body)}</span>
        </div>
        <button type="button" class="net-banner-close" onclick="dismissNetworkBanner()" aria-label="Close">
          ${iconClose}
        </button>
      </div>`;
}

function dismissNetworkBanner() {
  if (networkOnlineTimer !== null) {
    clearTimeout(networkOnlineTimer);
    networkOnlineTimer = null;
  }
  networkState = 'online';
  renderNetworkBanner();
}

function handleNetworkOffline() {
  if (networkOnlineTimer !== null) {
    clearTimeout(networkOnlineTimer);
    networkOnlineTimer = null;
  }
  networkWasOffline = true;
  networkChecking = false;
  networkState = 'offline';
  renderNetworkBanner();
}

function handleNetworkOnline(force = false) {
  if (!networkWasOffline && !force) return;
  if (networkOnlineTimer !== null) {
    clearTimeout(networkOnlineTimer);
    networkOnlineTimer = null;
  }
  networkWasOffline = false;
  networkChecking = false;
  networkState = 'restored';
  renderNetworkBanner();

  const introError = $('intro-error');
  if (introError && introError.textContent === g(U.offlineStartError)) {
    introError.textContent = '';
  }

  if (location.hash === '#admin' && adminSession && adminDataLoaded) {
    refreshDashboardFeedback();
  } else if (location.hash !== '#admin' && !departmentsLoaded && !loadCompletion()) {
    loadDepartments().then(() => {
      if (location.hash !== '#admin' && !loadCompletion() && flow()[i] === 'dept') {
        render(false);
      }
    }).catch(() => { });
  }

  networkOnlineTimer = setTimeout(() => {
    networkOnlineTimer = null;
    if (networkState === 'restored') {
      networkState = 'online';
      renderNetworkBanner();
    }
  }, 4200);
}

async function checkNetworkConnection() {
  if (networkChecking) return;
  networkChecking = true;
  renderNetworkBanner();
  try {
    if (isAppOffline()) {
      networkChecking = false;
      renderNetworkBanner();
      return;
    }
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timeoutId = controller ? setTimeout(() => controller.abort(), 5000) : null;
    try {
      const res = await fetch(`${API_ORIGIN}/api/health`, {
        method: 'GET',
        cache: 'no-store',
        credentials: 'include',
        signal: controller ? controller.signal : undefined
      });
      if (timeoutId !== null) clearTimeout(timeoutId);
      if (res) {
        handleNetworkOnline(true);
        return;
      }
    } catch (err) {
      if (timeoutId !== null) clearTimeout(timeoutId);
    }
  } finally {
    if (networkState === 'offline') {
      networkChecking = false;
      renderNetworkBanner();
    }
  }
}

function initNetworkStatus() {
  if (typeof window !== 'undefined') {
    window.__dmcNetworkManaged = true;
  }
  addEventListener('offline', handleNetworkOffline);
  addEventListener('online', () => handleNetworkOnline(false));
  if (isAppOffline()) {
    handleNetworkOffline();
  }
}

/* ---------- Splash & Welcome Animation ---------- */
let splashAnimTimers = [];

function animateWelcomeText(text) {
  const wl = $('wl');
  if (!wl) return;
  wl.innerHTML = [...text].map((c, n) =>
    `<span style="animation-delay:${n * 0.032}s">${c === ' ' ? '&nbsp;' : esc(c)}</span>`
  ).join('');
}

function selectSplashLang(code) {
  if (welcomeTimer) {
    clearTimeout(welcomeTimer);
    welcomeTimer = null;
  }
  splashAnimTimers.forEach(clearTimeout);
  splashAnimTimers = [];
  if (IX.hasOwnProperty(code)) {
    S.lang = code;
    if (document && document.documentElement) document.documentElement.lang = code;
  }
  if (networkState !== 'online') renderNetworkBanner();
  hideSplash(() => renderIntro());
}

function startSplashSequence() {
  const wl = $('wl');
  const langsBox = $('splash-langs');
  if (!wl) return;

  const welcomeMessages = [
    'Bienvenue à DMC Hospital',          // French
    'Murakaza neza kuri DMC Hospital',   // Kinyarwanda
    'Welcome to DMC Hospital'            // English
  ];

  splashAnimTimers.forEach(clearTimeout);
  splashAnimTimers = [];

  // 1. French animation at 350ms
  splashAnimTimers.push(setTimeout(() => {
    animateWelcomeText(welcomeMessages[0]);
  }, 350));

  // 2. Kinyarwanda animation at 2000ms
  splashAnimTimers.push(setTimeout(() => {
    animateWelcomeText(welcomeMessages[1]);
  }, 2000));

  // 3. English animation at 3700ms
  splashAnimTimers.push(setTimeout(() => {
    animateWelcomeText(welcomeMessages[2]);
  }, 3700));

  // Reveal language button options right after the 3 animations at 5200ms
  splashAnimTimers.push(setTimeout(() => {
    if (langsBox) langsBox.classList.add('visible');
  }, 5200));
}

/* ---------- Boot ---------- */
async function boot() {
  const adm = location.hash === '#admin', s = $('splash');
  if (welcomeTimer) {
    clearTimeout(welcomeTimer);
    welcomeTimer = null;
  }
  splashAnimTimers.forEach(clearTimeout);
  splashAnimTimers = [];

  if (adm) {
    if (s) s.remove();
    if (networkState !== 'online') renderNetworkBanner();
    adminLoading = true;
    admin();
    await initializeAdmin();
    return;
  }
  if (loadCompletion()) {
    if (s) s.remove();
    if (networkState !== 'online') renderNetworkBanner();
    renderComplete(completedReviewEligible, completedFollowUp);
    return;
  }
  if (loadSurveyProgress()) {
    if (s) s.remove();
    if (networkState !== 'online') renderNetworkBanner();
    render(false);
    if (!departmentsLoaded && !isAppOffline()) {
      loadDepartments().then(() => {
        if (location.hash !== '#admin' && !loadCompletion() && flow()[i] === 'dept') {
          render(false);
        }
      }).catch(() => { });
    }
    return;
  }
  if (s) {
    currentSurveyView = 'splash';
    teardownScrollPrompt();
    startSplashSequence();
    return;
  }
  renderIntro();
}

function startApp() {
  boot().catch((error) => {
    console.error('Could not start the app:', error);
    const app = $('app');
    if (app) app.innerHTML = `<main class="card" role="alert"><p class="error">The app could not start. Check the server connection and try again.</p></main>`;
  });
}

addEventListener('hashchange', () => {
  if (location.hash !== '#admin') stopDashboardFeedbackRefresh();
  startApp();
});
addEventListener('focus', refreshDashboardFeedback);
addEventListener('dmc-auth-state-change', (event) => {
  if (event.detail.event === 'SIGNED_OUT') {
    adminSession = null;
    tab = 'stats';
    stopDashboardFeedbackRefresh();
    feedbackResponses = [];
    adminDataLoaded = false;
    if (location.hash === '#admin') location.assign('login.html');
  }
});
initNetworkStatus();
warmupServer();
startApp();

/* ==========================================================================
   Staff Alerts & Contacts Management Client Logic
   ========================================================================== */

async function acknowledgeAlert(alertOrFeedbackId) {
  try {
    await apiRequest('/api/admin/alerts/' + encodeURIComponent(alertOrFeedbackId) + '/acknowledge', 'POST', {});
    feedbackAlerts = feedbackAlerts.map((a) => {
      if (a.id === alertOrFeedbackId || a.feedback_id === alertOrFeedbackId) {
        return {
          ...a,
          status: 'acknowledged',
          acknowledged_at: new Date().toISOString(),
          acknowledged_by: adminSession?.user?.name || adminSession?.user?.username || 'Dashboard Staff'
        };
      }
      return a;
    });
    admin();
    uiCraft()?.pulseConfirm(null, { tone: 'success', message: 'Alert acknowledged' });
  } catch (err) {
    console.error('Failed to acknowledge alert:', err);
    await showNoticeDialog({
      icon: 'bx-error-circle',
      tone: 'danger',
      badge: 'Alert Action Failed',
      title: 'Could Not Acknowledge Alert',
      description: 'Could not acknowledge alert: ' + (err.message || 'Unknown error')
    });
  }
}

async function loadAlertContacts() {
  alertContactsLoading = true;
  alertContactsError = '';
  admin();
  try {
    const contacts = await apiRequest('/api/admin/alert-contacts');
    alertContacts = Array.isArray(contacts) ? contacts : [];
    alertContactsLoaded = true;
  } catch (err) {
    console.error('Failed to load alert contacts:', err);
    alertContactsError = 'Could not load alert contacts. Please check your admin permissions.';
  } finally {
    alertContactsLoading = false;
    admin();
  }
}

function buildAddContactModalInnerHtml() {
  const deptList = (cfg.depts || []).filter((d) => d.active);
  return `
    <div class="pm-modal-header">
      <div class="pm-modal-header-main">
        <div class="pm-modal-badge-icon" aria-hidden="true"><i class='bx bx-bell-plus'></i></div>
        <div>
          <span class="pm-modal-eyebrow">InTouch SMS & Nodemailer Dispatch</span>
          <h3 class="pm-modal-title" id="alert-contact-dialog-title">Add Staff Alert Contact</h3>
          <p class="pm-modal-subtitle">Configure real-time SMS and Email alerts for hospital staff by department scope and minimum severity threshold.</p>
        </div>
      </div>
      <button class="dialog-close-btn" type="button" onclick="closeAddContactModal()" aria-label="Close dialog">&times;</button>
    </div>
    <form onsubmit="handleSaveAlertContact(event)">
      <div class="pm-modal-body">
        <div class="pm-error-banner" id="alert-contact-modal-error" role="alert" hidden>
          <i class='bx bx-error-circle'></i>
          <span id="alert-contact-modal-error-text"></span>
        </div>
        <div class="pm-form-grid-2">
          <div class="pm-field">
            <label class="pm-label" for="ac-name-input"><span>Staff Full Name</span></label>
            <div class="pm-input-wrap">
              <i class='bx bx-user pm-input-icon' aria-hidden="true"></i>
              <input type="text" id="ac-name-input" name="name" class="pm-input" required placeholder="e.g. Dr. Keza Alice">
            </div>
          </div>
          <div class="pm-field">
            <label class="pm-label" for="ac-role-input"><span>Staff Role / Title</span></label>
            <div class="pm-input-wrap">
              <i class='bx bx-id-card pm-input-icon' aria-hidden="true"></i>
              <input type="text" id="ac-role-input" name="role" class="pm-input" placeholder="e.g. Head Nurse, Quality Lead">
            </div>
          </div>
        </div>
        <div class="pm-form-grid-2">
          <div class="pm-field">
            <label class="pm-label" for="ac-phone-input">
              <span>Phone (InTouch SMS)</span>
              <span class="pm-label-tag">Urgent</span>
            </label>
            <div class="pm-input-wrap">
              <i class='bx bx-phone pm-input-icon' aria-hidden="true"></i>
              <input type="tel" id="ac-phone-input" name="phone" class="pm-input" placeholder="0788123456 or +250...">
            </div>
          </div>
          <div class="pm-field">
            <label class="pm-label" for="ac-email-input">
              <span>Email (Nodemailer)</span>
              <span class="pm-label-tag">Standard</span>
            </label>
            <div class="pm-input-wrap">
              <i class='bx bx-envelope pm-input-icon' aria-hidden="true"></i>
              <input type="email" id="ac-email-input" name="email" class="pm-input" placeholder="staff@dmchospital.org">
            </div>
          </div>
        </div>
        <div class="pm-form-grid-2">
          <div class="pm-field">
            <label class="pm-label" for="ac-dept-select">
              <span>Assigned Department</span>
              <span class="pm-label-tag">Scope</span>
            </label>
            <div class="dmc-select-wrap">
              <i class='bx bx-buildings dmc-select-icon' aria-hidden="true"></i>
              <select name="department_id" id="ac-dept-select" class="dmc-select">
                <option value="">All Departments (Hospital-Wide / Duty Pool)</option>
                ${deptList.map((d) => `<option value="${esc(d.id)}">${esc(d.n[0])}</option>`).join('')}
              </select>
              <i class='bx bx-chevron-down dmc-select-arrow' aria-hidden="true"></i>
            </div>
          </div>
          <div class="pm-field">
            <label class="pm-label" for="ac-severity-select">
              <span>Minimum Severity</span>
              <span class="pm-label-tag">Threshold</span>
            </label>
            <div class="dmc-select-wrap">
              <i class='bx bx-shield-quarter dmc-select-icon' aria-hidden="true"></i>
              <select name="min_severity" id="ac-severity-select" class="dmc-select">
                <option value="normal">Normal (All flagged feedback)</option>
                <option value="high">High (High & Critical only)</option>
                <option value="critical">Critical Only (Safety alarms)</option>
              </select>
              <i class='bx bx-chevron-down dmc-select-arrow' aria-hidden="true"></i>
            </div>
          </div>
        </div>
        <div class="pm-toggle-list">
          <label class="pm-toggle-item">
            <input type="checkbox" name="is_duty_manager" value="1">
            <span><b>Duty Manager:</b> Receives all Critical alerts hospital-wide & unacknowledged escalations.</span>
          </label>
          <label class="pm-toggle-item">
            <input type="checkbox" name="opt_in" value="1" checked>
            <span><b>Opt-In Consent:</b> Staff member consented to receive alerts at this phone and email.</span>
          </label>
          <label class="pm-toggle-item">
            <input type="checkbox" name="alert_enabled" value="1" checked>
            <span><b>Enable Alerts:</b> Actively dispatch notifications to this contact.</span>
          </label>
        </div>
      </div>
      <div class="pm-modal-footer">
        <button type="button" class="adm-btn" onclick="closeAddContactModal()">Cancel</button>
        <button type="submit" class="adm-btn primary"><i class='bx bx-check-shield'></i> Save Contact</button>
      </div>
    </form>`;
}

function openAddContactModal() {
  showAddContactModal = true;
  const dialog = $('alert-contact-dialog');
  if (dialog && typeof dialog.showModal === 'function') {
    dialog.innerHTML = buildAddContactModalInnerHtml();
    if (!dialog.open) dialog.showModal();
    const input = $('ac-name-input');
    if (input && typeof input.focus === 'function') {
      setTimeout(() => input.focus(), 30);
    }
    return;
  }
  admin();
}

function closeAddContactModal() {
  showAddContactModal = false;
  const dialog = $('alert-contact-dialog');
  if (dialog && typeof dialog.close === 'function') {
    if (dialog.open) dialog.close();
    dialog.innerHTML = '';
    return;
  }
  admin();
}

async function handleSaveAlertContact(event) {
  event.preventDefault();
  const form = event.target;
  const name = form.name.value.trim();
  const phone = form.phone.value.trim();
  const email = (form.email?.value || '').trim();
  const deptId = form.department_id.value || null;
  const role = form.role.value.trim();
  const isDutyMgr = form.is_duty_manager.checked;
  const minSev = form.min_severity.value;
  const alertEnabled = form.alert_enabled.checked;
  const smsEnabled = form.sms_enabled ? form.sms_enabled.checked : true;
  const emailEnabled = form.email_enabled ? form.email_enabled.checked : true;
  const optIn = form.opt_in.checked;

  const showContactError = (msg) => {
    const errBanner = $('alert-contact-modal-error');
    const errText = $('alert-contact-modal-error-text');
    if (errBanner && errText) {
      errText.textContent = msg;
      errBanner.hidden = false;
    } else {
      showNoticeDialog({
        icon: 'bx-error-circle',
        tone: 'warning',
        badge: 'Validation Error',
        title: 'Check Contact Details',
        description: msg
      });
    }
  };

  if (!name) {
    showContactError('Please enter staff full name.');
    return;
  }

  let cleanPhone = phone.replace(/[\s\-\(\)\.]/g, '');
  if (cleanPhone) {
    if (/^07[2389]\d{7}$/.test(cleanPhone)) {
      cleanPhone = '+250' + cleanPhone.slice(1);
    } else if (/^7[2389]\d{7}$/.test(cleanPhone)) {
      cleanPhone = '+250' + cleanPhone;
    } else if (cleanPhone.startsWith('2507') && cleanPhone.length === 12) {
      cleanPhone = '+' + cleanPhone;
    } else if (!/^\+[1-9]\d{7,14}$/.test(cleanPhone)) {
      showContactError('Phone number must be a valid Rwanda mobile (e.g. 0788123456) or international (+250...).');
      return;
    }
  }

  if (!cleanPhone && !email) {
    showContactError('Please enter at least a phone number (for SMS) or email address (for Email alerts).');
    return;
  }

  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    showContactError('Please enter a valid email address.');
    return;
  }

  const submitBtn = typeof form.querySelector === 'function' ? form.querySelector('button[type="submit"]') : null;
  const origBtnHtml = submitBtn ? submitBtn.innerHTML : '';
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.innerHTML = "<i class='bx bx-loader-alt bx-spin'></i> Saving…";
  }

  try {
    await apiRequest('/api/admin/alert-contacts', 'POST', {
      name,
      phone_e164: cleanPhone,
      email,
      department_id: deptId,
      role: role || 'Staff',
      is_duty_manager: isDutyMgr,
      min_severity: minSev,
      alert_enabled: alertEnabled,
      sms_enabled: smsEnabled,
      email_enabled: emailEnabled,
      opt_in: optIn
    });
    uiCraft()?.pulseConfirm(submitBtn, { tone: 'success', message: `${name} added to alert contacts` });
    closeAddContactModal();
    await loadAlertContacts();
    await showNoticeDialog({
      icon: 'bx-check-shield',
      tone: 'success',
      badge: 'Alert Contact Added',
      title: 'Staff Alert Contact Saved',
      description: `${name} has been registered to receive hospital feedback alerts.`,
      detailsHtml: `<div class="action-summary-card">
        <div class="action-summary-row">
          <span class="action-summary-label"><i class='bx bx-user'></i> Contact</span>
          <span class="action-summary-val">${esc(name)} (${esc(role || 'Staff')})</span>
        </div>
        ${cleanPhone ? `<div class="action-summary-row"><span class="action-summary-label"><i class='bx bx-phone'></i> InTouch SMS</span><span class="action-summary-val" style="color:#2563eb">${esc(cleanPhone)}</span></div>` : ''}
        ${email ? `<div class="action-summary-row"><span class="action-summary-label"><i class='bx bx-envelope'></i> Email</span><span class="action-summary-val">${esc(email)}</span></div>` : ''}
      </div>`
    });
  } catch (err) {
    console.error('Failed to save alert contact:', err);
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.innerHTML = origBtnHtml;
    }
    showContactError('Could not save alert contact: ' + (err.message || 'Error occurred'));
  }
}

async function handleDeleteAlertContact(id, name) {
  const ok = await showActionDialog({
    icon: 'bx-trash',
    tone: 'danger',
    badge: 'Remove Alert Contact',
    title: 'Delete Alert Contact?',
    description: `Are you sure you want to delete alert contact ${name}? They will no longer receive SMS or Email notifications.`,
    confirmLabel: 'Delete contact',
    confirmIcon: 'bx-trash'
  });
  if (!ok) return;
  try {
    await apiRequest('/api/admin/alert-contacts/' + encodeURIComponent(id), 'DELETE');
    alertContacts = alertContacts.filter((c) => c.id !== id);
    admin();
    uiCraft()?.pulseConfirm(null, { tone: 'danger', message: `Removed ${name}` });
  } catch (err) {
    console.error('Failed to delete alert contact:', err);
    await showNoticeDialog({
      icon: 'bx-error-circle',
      tone: 'danger',
      badge: 'Delete Failed',
      title: 'Could Not Delete Contact',
      description: 'Could not delete contact: ' + (err.message || 'Error occurred')
    });
  }
}

async function handleToggleAlertContact(id, currentEnabled) {
  const contact = alertContacts.find((c) => c.id === id);
  if (!contact) return;
  try {
    await apiRequest('/api/admin/alert-contacts', 'POST', {
      id: contact.id,
      name: contact.name,
      phone_e164: contact.phone_e164,
      email: contact.email || '',
      department_id: contact.department_id,
      role: contact.role,
      is_duty_manager: contact.is_duty_manager,
      min_severity: contact.min_severity,
      alert_enabled: !currentEnabled,
      opt_in: Boolean(contact.whatsapp_opt_in_at || contact.sms_opt_in_at)
    });
    contact.alert_enabled = !currentEnabled;
    admin();
    uiCraft()?.pulseConfirm(null, {
      tone: contact.alert_enabled ? 'success' : 'info',
      message: `${contact.name} alerts ${contact.alert_enabled ? 'resumed' : 'paused'}`
    });
  } catch (err) {
    console.error('Failed to toggle contact:', err);
    await showNoticeDialog({
      icon: 'bx-error-circle',
      tone: 'danger',
      badge: 'Status Update Failed',
      title: 'Could Not Update Contact Status',
      description: 'Could not update contact status: ' + (err.message || 'Error occurred')
    });
  }
}

async function handleTestAlertContact(id, name) {
  try {
    const res = await apiRequest('/api/admin/alert-contacts/' + encodeURIComponent(id) + '/test', 'POST', {});
    const dryRun = res.result?.dryRun;
    const msgId = res.result?.messageId || 'simulated';
    await showNoticeDialog({
      icon: 'bx-check-shield',
      tone: 'success',
      badge: dryRun ? 'Dry-Run Mode' : 'Live Dispatch',
      title: `Test Alert Sent to ${name}`,
      description: dryRun
        ? 'System is in DRY-RUN mode; test alert was logged to server without charging SMS or SMTP.'
        : 'Test alert was dispatched via InTouch SMS / Nodemailer.',
      detailsHtml: `<div class="action-summary-card">
        <div class="action-summary-row">
          <span class="action-summary-label"><i class='bx bx-user'></i> Recipient</span>
          <span class="action-summary-val">${esc(name)}</span>
        </div>
        <div class="action-summary-row">
          <span class="action-summary-label"><i class='bx bx-hash'></i> Message ID</span>
          <span class="action-summary-val"><code>${esc(String(msgId))}</code></span>
        </div>
      </div>`
    });
  } catch (err) {
    console.error('Test alert failed:', err);
    await showNoticeDialog({
      icon: 'bx-error-circle',
      tone: 'danger',
      badge: 'Dispatch Error',
      title: 'Test Alert Failed',
      description: 'Test alert failed: ' + (err.message || 'Error sending test')
    });
  }
}

function alertContactsUI() {
  if (alertContactsLoading) {
    return `<div class="card" role="status" aria-live="polite">
      <p class="hint" style="margin:0 0 12px">Loading alert contacts…</p>
      <div class="dmc-skeleton-kpis" aria-hidden="true">
        <div class="dmc-skel-card"><span class="dmc-skel-line md"></span><span class="dmc-skel-line sm"></span><span class="dmc-skel-line lg"></span></div>
        <div class="dmc-skel-card"><span class="dmc-skel-line md"></span><span class="dmc-skel-line sm"></span><span class="dmc-skel-line lg"></span></div>
        <div class="dmc-skel-card"><span class="dmc-skel-line md"></span><span class="dmc-skel-line sm"></span><span class="dmc-skel-line lg"></span></div>
      </div>
    </div>`;
  }
  if (alertContactsError) {
    return `<div class="card" role="alert"><p class="error">${esc(alertContactsError)}</p><button class="adm-btn" onclick="loadAlertContacts()">Retry</button></div>`;
  }

  const hasNativeContactDialog = Boolean($('alert-contact-dialog') && typeof $('alert-contact-dialog').showModal === 'function');
  const modalHtml = showAddContactModal && !hasNativeContactDialog ? `
    <div class="pm-modal-overlay-fallback" onclick="if(event.target===this)closeAddContactModal()">
      <div class="pm-modal-card">
        ${buildAddContactModalInnerHtml()}
      </div>
    </div>` : '';

  const contactsHtml = alertContacts.length ? `
    <div class="contacts-grid">
      ${alertContacts.map((c) => {
        const safeUserId = c.user_id && /^[A-Za-z0-9_-]+$/.test(c.user_id) ? c.user_id : '';
        return `
        <div class="contact-card ${c.alert_enabled ? '' : 'disabled'}">
          <div class="contact-card-top">
            <div>
              <h4 class="contact-card-title">${esc(c.name)}</h4>
              <div class="contact-card-meta">
                ${c.phone_e164 ? `<span><i class='bx bx-message-rounded-dots' style="color:#2563eb"></i> SMS: <strong>${esc(c.phone_e164)}</strong></span>` : ''}
                ${c.email ? `<span><i class='bx bx-envelope' style="color:#ea580c"></i> Email: <strong>${esc(c.email)}</strong></span>` : ''}
                <span><i class='bx bx-buildings'></i> ${esc(c.department_name || 'Hospital-Wide / All Departments')}</span>
                <span><i class='bx bx-id-card'></i> ${esc(c.role || 'Staff')}</span>
              </div>
            </div>
          </div>
          <div class="contact-card-badges">
            <span class="user-role" style="background:#2563eb15;color:#2563eb;border:1px solid #2563eb40"><i class='bx bx-broadcast'></i> All Alerts</span>
            ${c.is_duty_manager ? '<span class="badge-duty-mgr"><i class=\'bx bx-shield-quarter\'></i> Duty Manager</span>' : ''}
            <span class="badge-severity badge-severity-${esc(c.min_severity || 'normal')}">Min: ${esc(c.min_severity || 'normal')}</span>
            <span class="user-role status-${c.alert_enabled ? 'approved' : 'deactivated'}" style="font-size:11px">${c.alert_enabled ? 'Alerts ON' : 'Paused'}</span>
          </div>
          <div class="contact-card-actions">
            <button class="adm-btn adm-btn-test-alert" onclick="handleTestAlertContact('${c.id}', '${esc(c.name)}')"><i class='bx bx-send'></i> Send Test Alert</button>
            ${safeUserId ? `<button class="adm-btn" onclick="openUpdatePhoneModal('${safeUserId}', '${esc(c.name)}', '${esc(c.phone_e164 || '')}')"><i class='bx bx-phone'></i> Phone</button>` : ''}
            <button class="adm-btn" onclick="handleToggleAlertContact('${c.id}', ${c.alert_enabled})">${c.alert_enabled ? 'Pause' : 'Resume'}</button>
            <button class="adm-btn danger" onclick="handleDeleteAlertContact('${c.id}', '${esc(c.name)}')"><i class='bx bx-trash'></i></button>
          </div>
        </div>`;
      }).join('')}
    </div>` : `
    <div style="text-align:center;padding:48px 16px;background:var(--surface-2);border-radius:var(--radius-md);border:1px dashed var(--border)">
      <i class='bx bx-bell' style="font-size:48px;color:var(--red);margin-bottom:8px"></i>
      <h3 style="margin:4px 0">No Staff Alert Contacts Configured</h3>
      <p class="hint" style="max-width:480px;margin:4px auto 16px">Every account created with a phone number is automatically added here to receive all InTouch SMS alerts. You can also add additional contacts manually.</p>
      <button class="adm-btn primary" onclick="openAddContactModal()"><i class='bx bx-plus'></i> Add First Contact</button>
    </div>`;

  return `
    ${modalHtml}
    <div class="card">
      <div class="contacts-header-bar">
        <div>
          <h3 style="margin:0"><i class='bx bx-bell' style="color:var(--red)"></i> Staff Alert Contacts (${alertContacts.length})</h3>
          <p class="hint" style="margin:2px 0 0">All flagged patient feedback texts are routed via InTouch SMS to every active account with a phone number (no category filtering). Payloads contain NO patient names or text.</p>
        </div>
        <div style="display:flex;align-items:center;gap:8px">
          <button class="adm-btn" onclick="loadAlertContacts()"><i class='bx bx-refresh'></i> Refresh</button>
          <button class="adm-btn primary" onclick="openAddContactModal()"><i class='bx bx-user-plus'></i> Add Contact</button>
        </div>
      </div>
      ${contactsHtml}
    </div>`;
}

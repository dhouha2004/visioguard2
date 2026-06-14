import ar from './locales/ar.json';
import en from './locales/en.json';
import fr from './locales/fr.json';
import { preAuthTranslations } from './preauthTranslations';

export const supportedLanguages = ['fr', 'en', 'ar'] as const;
export type LanguageCode = (typeof supportedLanguages)[number];

export type TranslationOptions = Record<
  string,
  string | number | boolean | null | undefined
> & {
  defaultValue?: string;
  lng?: LanguageCode;
};

export const languageLocales: Record<LanguageCode, string> = {
  fr: 'fr-FR',
  en: 'en-US',
  ar: 'ar-SA',
};

export const translations = {
  fr: {
    ...fr,
    preauth: preAuthTranslations.fr,
    accessibility: {
      loadingApplication: "Chargement de l'application",
      doubleTapConfirm: 'Touchez deux fois pour confirmer.',
      doubleTapSelect: 'Touchez deux fois pour selectionner.',
      doubleTapOpen: 'Touchez deux fois pour ouvrir.',
      doubleTapGoBack: "Touchez deux fois pour revenir a l'ecran precedent.",
      doubleTapActivate: 'Touchez deux fois pour activer.',
      passwordShow: 'Afficher le mot de passe',
      passwordHide: 'Masquer le mot de passe',
    },
    languageNames: {
      fr: 'Francais',
      en: 'Anglais',
      ar: 'Arabe',
    },
    assistantSettings: {
      title: 'Profil assistant',
      settings: 'Parametres',
      languageSettings: 'Parametres de langue, actuellement {{language}}',
      unlinkAccount: "Dissocier l'utilisateur",
      unlinkAccessibilityLabel: "Dissocier de l'utilisateur associe",
      unlinkConfirmTitle: 'Dissocier le compte',
      unlinkConfirmMessage: "Voulez-vous vraiment dissocier cet utilisateur ?",
      unlinkSuccess: 'Compte dissocie.',
      unlinkNoPairing: 'Aucun utilisateur associe.',
      unlinkFailed: 'Dissociation impossible.',
      logout: 'Se deconnecter',
      logoutAccessibilityLabel: "Se deconnecter de l'application",
      logoutConfirmTitle: 'Deconnexion',
      logoutConfirmMessage: 'Voulez-vous vous deconnecter et revenir au choix de la langue ?',
      logoutSuccess: 'Deconnexion effectuee.',
      noPairedUser: 'Aucun utilisateur associe',
    },
    auth: {
      ...fr.auth,
      createAccountSubtitle: 'Creez votre compte pour commencer',
      passwordMismatch: 'Les mots de passe ne correspondent pas',
      passwordTooShort: 'Le mot de passe doit contenir au moins 6 caracteres',
    },
    home: {
      ...fr.home,
      voiceReady: 'Interaction vocale prete.',
      cameraPreviewReady: 'Camera activee en arriere-plan.',
      objectAnalysis: "Analyse de l'environnement",
    },
    camera: {
      ...fr.camera,
      title: 'Camera',
    },
    scene: {
      ...fr.scene,
      title: "Analyse de l'environnement",
      descriptionLabel: "Description de l'environnement :",
      liveModeActive: "Capture manuelle de l'environnement",
      liveModeHint:
        "Pointez la camera arriere vers l'avant, puis touchez l'ecran ou le bouton capturer pour lancer l'analyse quand vous le souhaitez.",
      latestUpdate: 'Derniere mise a jour',
      noHazards: 'Aucun danger immediat detecte',
      objectsNearby: 'Reperes proches',
      riskNone: 'Passage degage',
      riskLow: 'Risque faible',
      riskMedium: 'Attention',
      riskHigh: 'Risque eleve',
      riskCritical: 'Danger critique',
    },
    expiry: {
      ...fr.expiry,
      autoCaptureActive: "Pret pour le scan de la date d'expiration. Touchez pour capturer.",
      autoCaptureHint:
        "Pointez la camera vers la date limite ou la mention EXP, puis touchez l'ecran ou le bouton capturer pour lancer l'analyse.",
      warning: 'Expire bientot',
      liveModeActive: "Capture manuelle de la date d'expiration",
      liveModeHint:
        "Pointez la camera arriere vers la date limite ou la mention EXP, puis touchez l'ecran ou le bouton capturer pour lancer l'analyse.",
      latestUpdate: 'Derniere analyse',
    },
    ocr: {
      ...fr.ocr,
      apiKeyMissing:
        "Ajoutez EXPO_PUBLIC_VISION_API_KEY dans .env.local puis redemarrez l'application pour activer l'analyse de l'environnement et la lecture vocale par IA.",
      apiKeyInvalid:
        "La cle Gemini dans .env.local est invalide. Remplacez EXPO_PUBLIC_VISION_API_KEY par une vraie cle Google AI Studio puis redemarrez l'application pour reactiver l'analyse de l'environnement.",
      recapturePrompt:
        'Aucun texte detecte. Veuillez reprendre la photo en gardant le telephone stable.',
    },
    voiceAssistant: {
      ...fr.voiceAssistant,
      title: 'Talk to VisioGuard',
      subtitle:
        "Maintenez le microphone central pour parler. VisioGuard ecoute, transcrit votre voix, comprend votre question avec l IA et lit automatiquement la reponse a voix haute.",
      holdToTalk: 'Maintenez pour parler',
      releaseToSend: 'Relachez pour envoyer',
      idleState: 'En attente',
      ready: 'Maintenez le microphone pour parler a VisioGuard.',
      preparing: 'Preparation du microphone...',
      listening: "J'ecoute...",
      processing: 'Traitement en cours...',
      thinking: 'Traitement en cours...',
      speaking: 'Lecture en cours...',
      replyReady: 'Pret a poursuivre la conversation.',
      requestTimedOut: 'La reponse prend trop de temps. Veuillez reessayer.',
      serviceUnavailable:
        "Les reponses vocales ne sont pas disponibles pour le moment. Le serveur n'est pas encore configure pour l'IA vocale.",
      serverSetupRequired:
        'Les reponses vocales ne sont pas disponibles pour le moment. La configuration audio du serveur doit etre terminee.',
      languageLabel: 'Langue de reponse',
      languageArabic: 'Arabe',
      languageFrench: 'Francais',
      languageEnglish: 'Anglais',
      conversationEmptyTitle: 'La conversation vocale commencera ici.',
      conversationEmptyBody:
        'Maintenez le microphone, parlez naturellement, puis relachez pour envoyer votre question.',
      tapToStartHint: 'Touchez deux fois avec le lecteur d ecran pour commencer l ecoute.',
      tapAgainToSendHint:
        'Touchez deux fois avec le lecteur d ecran pour envoyer votre message.',
      holdToTalkHint: 'Maintenez le microphone pour parler, puis relachez pour envoyer.',
      releaseToSendHint: 'Relachez le microphone pour envoyer votre question.',
      screenReaderTapHint:
        'Avec le lecteur d ecran, touchez deux fois pour commencer a parler.',
      screenReaderSendHint:
        'Avec le lecteur d ecran, touchez deux fois pour envoyer votre question.',
      voiceDetected: 'Voix detectee en temps reel.',
      waitingForVoice: 'Parlez maintenant.',
      processingHint:
        'Votre voix est convertie en texte, envoyee a l IA, puis la reponse est preparee.',
      speakingHint: 'VisioGuard lit la reponse a voix haute.',
      idleInstruction:
        'Maintenez le seul bouton microphone au centre pour poser votre question. VisioGuard ecoute, comprend et repond a voix haute automatiquement.',
      microphoneButtonLabel: 'Microphone VisioGuard',
      lastQuestionLabel: 'Derniere question',
      lastAnswerLabel: 'Derniere reponse',
      resumeListening: 'Reprise automatique de l ecoute...',
      stopSpeaking: 'Arreter la lecture',
      clearConversation: 'Effacer le chat',
      conversationCleared: 'Conversation effacee.',
      permissionSettingsTitle: 'Acces microphone desactive',
      permissionSettingsBody:
        "Activez l acces au microphone dans les reglages pour enregistrer votre voix.",
      openSettings: 'Ouvrir les reglages',
      youLabel: 'Vous',
      assistantLabel: 'Assistant',
      statusLabel: 'Statut',
    },
    voiceAssistantAr: {
      ...ar.voiceAssistant,
      title: 'المساعد الصوتي الذكي',
      subtitle:
        'اضغط مطولا على الميكروفون وتحدث بالعربية أو الفرنسية أو الإنجليزية، وسيحوّل التطبيق كلامك إلى نص ثم يرد عليك صوتيا.',
      ready: 'اضغط مطولا على الميكروفون لطرح سؤالك التالي.',
      listening: 'أستمع الآن...',
      thinking: 'أفكر الآن...',
      speaking: 'أقرأ الرد الآن...',
      replyReady: 'جاهز للسؤال التالي.',
      serviceUnavailable:
        'الردود الصوتية غير متاحة حاليا. خادم الصوت الذكي لم يكتمل إعداده بعد.',
      serverSetupRequired:
        'الردود الصوتية غير متاحة حاليا. إعداد الصوت على الخادم ما زال غير مكتمل.',
      languageLabel: 'لغة رد المساعد',
      languageArabic: 'العربية',
      languageFrench: 'الفرنسية',
      languageEnglish: 'الإنجليزية',
      conversationEmptyTitle: 'ستظهر محادثتك هنا.',
      conversationEmptyBody:
        'اضغط مطولا على الميكروفون وتحدث بشكل طبيعي، ثم ستظهر الكتابة والرد مثل المحادثة.',
      resumeListening: 'جارٍ إعادة الاستماع تلقائيا...',
      stopSpeaking: 'إيقاف القراءة',
      clearConversation: 'مسح المحادثة',
      conversationCleared: 'تم مسح المحادثة.',
      permissionSettingsTitle: 'إذن الميكروفون متوقف',
      permissionSettingsBody:
        'فعّل إذن الميكروفون من الإعدادات حتى تتمكن من تسجيل صوتك.',
      openSettings: 'فتح الإعدادات',
      youLabel: 'أنت',
      assistantLabel: 'المساعد',
      statusLabel: 'الحالة',
    },
    pairing: {
      ...fr.pairing,
      title: 'Appairage',
      connectTitle: "Connecter un utilisateur",
      connectSubtitle:
        "Entrez le code numerique a 6 chiffres affiche dans le profil de l'utilisateur aveugle ou malvoyant.",
      identityTitle: 'Identite d appairage',
      generateCode: 'Voir le code',
      enterCode: 'Entrer le code',
      paired: 'Associe avec {{name}}',
      pending: 'En attente...',
      inviteCode: "Code d'appairage",
      myPairingCode: "Mon code d'appairage",
      accountCodeTitle: "Code d'appairage",
      accountCodeAssistantHint:
        "Seuls les comptes aveugles et malvoyants disposent d'un code d'appairage.",
      accountCodeSecondaryHint:
        "Les comptes assistant se connectent avec ce code, mais n'en recoivent pas.",
      blindIntro: 'Votre code numerique est pret. Partagez-le avec votre assistant.',
      assistantIntro: "Entrez le code d'appairage a 6 chiffres de l'utilisateur.",
      voiceCode: "Votre code d'appairage est {{code}}",
      uniqueCodeAnnouncement: "Votre code d'appairage unique est {{code}}. Veuillez le partager avec votre assistant pour lier vos comptes.",
      uniqueCodeInstructions: 'Partagez ce code avec votre assistant pour lier vos comptes.',
      codeVisibleWhilePaired:
        'Votre code et son QR restent visibles ici meme lorsqu un assistant est deja connecte.',
      assistantScanHint:
        'Votre assistant peut scanner ce QR code ou saisir le code a 6 chiffres manuellement.',
      codeReady: 'Code pret',
      codeUnavailable: 'Code indisponible',
      waitingForAssistant: "En attente de l'assistant",
      submitCode: 'Associer',
      connecting: 'Connexion...',
      connectedTo: 'Connexion reussie avec {{name}}.',
      connectedUserFallback: "l'utilisateur selectionne",
      speakCode: 'Lire le code',
      continueAfterCode: 'Continuer',
      continueToHome: "Continuer vers l'accueil",
      success: 'Appairage reussi.',
      failed: 'Appairage impossible.',
      invalidCode: "Entrez un code d'appairage valide.",
      activePairing: 'Appairage actif',
      codeAccessibilityLabel: "Code d'appairage {{code}}",
      inputAccessibilityLabel: "Champ du code d'appairage",
    },
    permissions: {
      ...fr.permissions,
      title: "Autorisations d'acces",
      subtitle: 'Autorisez ces acces pour activer la camera, la voix et les alertes.',
      cameraReason: "La camera est necessaire pour la detection d'objets et la lecture.",
      microphoneReason: 'Le microphone est necessaire pour les commandes vocales et les appels.',
      locationReason: 'La localisation est necessaire pour les alertes et la navigation.',
      requestOne: 'Autoriser {{permission}}',
      grantAll: 'Autoriser tout',
      continueToApp: 'Continuer',
      allGranted: 'Autorisations accordees.',
      saved: 'Autorisations enregistrees.',
    },
    onboarding: {
      ...fr.onboarding,
      languageSubtitle: 'Vous pourrez la modifier plus tard dans les parametres.',
      languagePrompt: 'Selectionnez votre langue pour continuer.',
      languageOptionHint: 'Choisir cette langue',
      languageSelected: '{{language}} selectionne',
      modeSubtitle: "Choisissez l'experience qui correspond a vos besoins.",
      modePrompt: "Selectionnez votre mode d'utilisation.",
      modeOptionHint: 'Choisir ce mode',
      modeActivated: '{{mode}} active',
    },
  },
  en: {
    ...en,
    preauth: preAuthTranslations.en,
    accessibility: {
      loadingApplication: 'Loading application',
      doubleTapConfirm: 'Double tap to confirm.',
      doubleTapSelect: 'Double tap to select.',
      doubleTapOpen: 'Double tap to open.',
      doubleTapGoBack: 'Double tap to go back to the previous screen.',
      doubleTapActivate: 'Double tap to activate.',
      passwordShow: 'Show password',
      passwordHide: 'Hide password',
    },
    languageNames: {
      fr: 'French',
      en: 'English',
      ar: 'Arabic',
    },
    assistantSettings: {
      title: 'Assistant Profile',
      settings: 'Settings',
      languageSettings: 'Language settings, currently {{language}}',
      unlinkAccount: 'Unlink Account',
      unlinkAccessibilityLabel: 'Unlink from paired user',
      unlinkConfirmTitle: 'Unlink account',
      unlinkConfirmMessage: 'Are you sure you want to unlink from the paired user?',
      unlinkSuccess: 'Account unlinked.',
      unlinkNoPairing: 'No paired user.',
      unlinkFailed: 'Unable to unlink account.',
      logout: 'Logout',
      logoutAccessibilityLabel: 'Logout from application',
      logoutConfirmTitle: 'Logout',
      logoutConfirmMessage: 'Do you want to logout and return to language selection?',
      logoutSuccess: 'Logged out.',
      noPairedUser: 'No Paired User',
    },
    auth: {
      ...en.auth,
      createAccountSubtitle: 'Create your account to get started',
      passwordMismatch: 'Passwords do not match',
      passwordTooShort: 'Password must be at least 6 characters',
    },
    home: {
      ...en.home,
      voiceReady: 'Voice interaction is ready.',
      cameraPreviewReady: 'Camera is active in the background.',
      objectAnalysis: 'Environment Analysis',
    },
    camera: {
      ...en.camera,
      title: 'Camera',
    },
    scene: {
      ...en.scene,
      title: 'Environment Analysis',
      descriptionLabel: 'Environment description:',
      liveModeActive: 'Manual environment capture',
      liveModeHint:
        'Point the back camera forward, then tap the screen or capture button whenever you want to analyze the scene.',
      latestUpdate: 'Latest update',
      noHazards: 'No immediate dangers detected',
      objectsNearby: 'Nearby landmarks',
      riskNone: 'Path looks clear',
      riskLow: 'Low risk',
      riskMedium: 'Caution',
      riskHigh: 'High risk',
      riskCritical: 'Critical danger',
    },
    expiry: {
      ...en.expiry,
      autoCaptureActive: 'Ready to scan the expiry date. Tap to capture.',
      autoCaptureHint:
        'Point the camera at the expiry label or EXP text, then tap the screen or the capture button to start the analysis.',
      warning: 'Expiring soon',
      liveModeActive: 'Manual expiry capture',
      liveModeHint:
        'Point the back camera at the expiry label or EXP text, then tap the screen or capture button to start the analysis.',
      latestUpdate: 'Latest scan',
    },
    ocr: {
      ...en.ocr,
      apiKeyMissing:
        'Add EXPO_PUBLIC_VISION_API_KEY to .env.local and restart the app to enable environment analysis and spoken AI guidance.',
      apiKeyInvalid:
        'The Gemini key in .env.local is invalid. Replace EXPO_PUBLIC_VISION_API_KEY with a real Google AI Studio key, then restart the app to restore environment analysis.',
      recapturePrompt:
        'No text was detected. Please recapture the image and hold the phone steady.',
    },
    voiceAssistant: {
      ...en.voiceAssistant,
      title: 'Talk to VisioGuard',
      subtitle:
        'Press and hold the center microphone to speak. VisioGuard listens, turns your speech into text, understands your question with AI, and reads the reply aloud automatically.',
      holdToTalk: 'Hold to talk',
      releaseToSend: 'Release to send',
      idleState: 'Idle',
      ready: 'Hold the microphone to speak to VisioGuard.',
      preparing: 'Preparing microphone...',
      listening: 'Listening...',
      processing: 'Processing...',
      thinking: 'Processing...',
      speaking: 'Speaking...',
      replyReady: 'Ready to continue the conversation.',
      requestTimedOut: 'The reply is taking too long. Please try again.',
      serviceUnavailable:
        'Voice replies are not available right now. The server is not configured for AI voice yet.',
      serverSetupRequired:
        'Voice replies are not available right now. The server audio setup still needs to be completed.',
      languageLabel: 'Assistant language',
      languageArabic: 'Arabic',
      languageFrench: 'French',
      languageEnglish: 'English',
      conversationEmptyTitle: 'Your voice conversation will appear here.',
      conversationEmptyBody:
        'Hold the microphone, speak naturally, then release to send your question.',
      tapToStartHint: 'With a screen reader, double tap to start listening.',
      tapAgainToSendHint: 'With a screen reader, double tap again to send your message.',
      holdToTalkHint: 'Press and hold the microphone to speak, then release to send.',
      releaseToSendHint: 'Release the microphone to send your question.',
      screenReaderTapHint: 'With a screen reader, double tap to start talking.',
      screenReaderSendHint: 'With a screen reader, double tap again to send your question.',
      voiceDetected: 'Voice detected in real time.',
      waitingForVoice: 'Speak now.',
      processingHint:
        'Your speech is being turned into text, sent to AI, and prepared for a spoken reply.',
      speakingHint: 'VisioGuard is reading the answer aloud.',
      idleInstruction:
        'Press and hold the single microphone button in the center to ask your question. VisioGuard will listen, understand, and answer aloud automatically.',
      microphoneButtonLabel: 'VisioGuard microphone',
      lastQuestionLabel: 'Last question',
      lastAnswerLabel: 'Last answer',
      resumeListening: 'Restarting listening automatically...',
      stopSpeaking: 'Stop speaking',
      clearConversation: 'Clear chat',
      conversationCleared: 'Conversation cleared.',
      permissionSettingsTitle: 'Microphone access is off',
      permissionSettingsBody:
        'Enable microphone access in Settings to record your voice.',
      openSettings: 'Open Settings',
      youLabel: 'You',
      assistantLabel: 'Assistant',
      statusLabel: 'Status',
    },
    pairing: {
      ...en.pairing,
      title: 'Pairing',
      connectTitle: 'Connect to User',
      connectSubtitle:
        'Enter the 6-digit pairing code shown in the blind or low-vision user profile.',
      identityTitle: 'Pairing Identity',
      generateCode: 'View Code',
      enterCode: 'Enter Code',
      paired: 'Paired with {{name}}',
      pending: 'Pending...',
      inviteCode: 'Pairing Code',
      myPairingCode: 'My Pairing Code',
      accountCodeTitle: 'Pairing code',
      accountCodeAssistantHint:
        'Only blind and low-vision accounts receive a pairing code.',
      accountCodeSecondaryHint:
        'Assistant accounts connect with this code but never receive one.',
      blindIntro: 'Your numeric pairing code is ready. Share it with your assistant.',
      assistantIntro: "Enter the user's 6-digit pairing code.",
      voiceCode: 'Your pairing code is {{code}}',
      uniqueCodeAnnouncement: 'Your unique pairing code is {{code}}. Please share this with your assistant to link your accounts.',
      uniqueCodeInstructions: 'Please share this code with your assistant to link your accounts.',
      codeVisibleWhilePaired:
        'Your code and QR stay visible here even after an assistant is connected.',
      assistantScanHint:
        'Your assistant can scan this QR code or enter the 6-digit code manually.',
      codeReady: 'Code ready',
      codeUnavailable: 'Pairing code unavailable',
      waitingForAssistant: 'Waiting for assistant',
      submitCode: 'Link Account',
      connecting: 'Connecting...',
      connectedTo: 'Connected successfully to {{name}}.',
      connectedUserFallback: 'the selected user',
      speakCode: 'Speak Code',
      continueAfterCode: 'Continue',
      continueToHome: 'Continue to Home',
      success: 'Pairing successful.',
      failed: 'Unable to pair accounts.',
      invalidCode: 'Enter a valid pairing code.',
      activePairing: 'Active pairing',
      codeAccessibilityLabel: 'Pairing code {{code}}',
      inputAccessibilityLabel: 'Pairing code field',
    },
    permissions: {
      ...en.permissions,
      title: 'Access Grants',
      subtitle: 'Allow these permissions to enable camera, voice, and safety alerts.',
      cameraReason: 'Camera is needed for object detection and reading.',
      microphoneReason: 'Microphone is needed for voice commands and calls.',
      locationReason: 'Location is needed for alerts and navigation.',
      requestOne: 'Allow {{permission}}',
      grantAll: 'Allow All',
      continueToApp: 'Continue',
      allGranted: 'Permissions granted.',
      saved: 'Permissions saved.',
    },
    onboarding: {
      ...en.onboarding,
      languageSubtitle: 'You can change it later in settings.',
      languagePrompt: 'Select your language to continue.',
      languageOptionHint: 'Choose this language',
      languageSelected: '{{language}} selected',
      modeSubtitle: 'Choose the experience that matches your needs.',
      modePrompt: 'Select your usage mode.',
      modeOptionHint: 'Choose this mode',
      modeActivated: '{{mode}} activated',
    },
  },
  ar: {
    ...ar,
    preauth: preAuthTranslations.ar,
    accessibility: {
      loadingApplication: 'تحميل التطبيق',
      doubleTapConfirm: 'اضغط مرتين للتأكيد.',
      doubleTapSelect: 'اضغط مرتين للاختيار.',
      doubleTapOpen: 'اضغط مرتين للفتح.',
      doubleTapGoBack: 'اضغط مرتين للعودة إلى الشاشة السابقة.',
      doubleTapActivate: 'اضغط مرتين للتفعيل.',
      passwordShow: 'إظهار كلمة المرور',
      passwordHide: 'إخفاء كلمة المرور',
    },
    languageNames: {
      fr: 'الفرنسية',
      en: 'الإنجليزية',
      ar: 'العربية',
    },
    assistantSettings: {
      title: 'ملف المساعد',
      settings: 'الإعدادات',
      languageSettings: 'إعدادات اللغة، حاليا {{language}}',
      unlinkAccount: 'فصل الحساب',
      unlinkAccessibilityLabel: 'فصل المستخدم المرتبط',
      unlinkConfirmTitle: 'فصل الحساب',
      unlinkConfirmMessage: 'هل تريد فصل المستخدم المرتبط؟',
      unlinkSuccess: 'تم فصل الحساب.',
      unlinkNoPairing: 'لا يوجد مستخدم مرتبط.',
      unlinkFailed: 'تعذر فصل الحساب.',
      logout: 'تسجيل الخروج',
      logoutAccessibilityLabel: 'تسجيل الخروج من التطبيق',
      logoutConfirmTitle: 'تسجيل الخروج',
      logoutConfirmMessage: 'هل تريد تسجيل الخروج والعودة إلى اختيار اللغة؟',
      logoutSuccess: 'تم تسجيل الخروج.',
      noPairedUser: 'لا يوجد مستخدم مرتبط',
    },
    auth: {
      ...ar.auth,
      createAccountSubtitle: 'أنشئ حسابك للبدء',
      passwordMismatch: 'كلمات المرور غير متطابقة',
      passwordTooShort: 'يجب أن تحتوي كلمة المرور على 6 أحرف على الأقل',
    },
    home: {
      ...ar.home,
      voiceReady: 'التفاعل الصوتي جاهز.',
      cameraPreviewReady: 'الكاميرا مفعلة في الخلفية.',
      objectAnalysis: '\u062a\u062d\u0644\u064a\u0644 \u0627\u0644\u0628\u064a\u0626\u0629',
    },
    camera: {
      ...ar.camera,
      title: 'الكاميرا',
    },
    ocr: {
      ...ar.ocr,
      recapturePrompt:
        '\u0644\u0645 \u064a\u062a\u0645 \u0627\u0643\u062a\u0634\u0627\u0641 \u0646\u0635. \u064a\u0631\u062c\u0649 \u0625\u0639\u0627\u062f\u0629 \u0627\u0644\u062a\u0642\u0627\u0637 \u0627\u0644\u0635\u0648\u0631\u0629 \u0645\u0639 \u0625\u0628\u0642\u0627\u0621 \u0627\u0644\u0647\u0627\u062a\u0641 \u062b\u0627\u0628\u062a\u0627.',
    },
    scene: {
      ...ar.scene,
      title: '\u062a\u062d\u0644\u064a\u0644 \u0627\u0644\u0628\u064a\u0626\u0629',
      descriptionLabel: '\u0648\u0635\u0641 \u0627\u0644\u0628\u064a\u0626\u0629:',
      liveModeActive: '\u062a\u062d\u0644\u064a\u0644 \u064a\u062f\u0648\u064a \u0644\u0644\u0628\u064a\u0626\u0629',
      liveModeHint:
        '\u0648\u062c\u0647 \u0627\u0644\u0643\u0627\u0645\u064a\u0631\u0627 \u0627\u0644\u062e\u0644\u0641\u064a\u0629 \u0625\u0644\u0649 \u0627\u0644\u0623\u0645\u0627\u0645\u060c \u062b\u0645 \u0627\u0644\u0645\u0633 \u0627\u0644\u0634\u0627\u0634\u0629 \u0623\u0648 \u0632\u0631 \u0627\u0644\u0627\u0644\u062a\u0642\u0627\u0637 \u0639\u0646\u062f\u0645\u0627 \u062a\u0631\u064a\u062f \u0628\u062f\u0621 \u0627\u0644\u062a\u062d\u0644\u064a\u0644.',
      latestUpdate: '\u0622\u062e\u0631 \u062a\u062d\u062f\u064a\u062b',
      noHazards: '\u0644\u0627 \u062a\u0648\u062c\u062f \u0645\u062e\u0627\u0637\u0631 \u0641\u0648\u0631\u064a\u0629 \u0648\u0627\u0636\u062d\u0629',
      objectsNearby: '\u0645\u0639\u0627\u0644\u0645 \u0642\u0631\u064a\u0628\u0629',
      riskNone: '\u0627\u0644\u0645\u0633\u0627\u0631 \u064a\u0628\u062f\u0648 \u0622\u0645\u0646\u064b\u0627',
      riskLow: '\u062e\u0637\u0631 \u0645\u0646\u062e\u0641\u0636',
      riskMedium: '\u0627\u0646\u062a\u0628\u0647',
      riskHigh: '\u062e\u0637\u0631 \u0639\u0627\u0644',
      riskCritical: '\u062e\u0637\u0631 \u062d\u0631\u062c',
    },
    expiry: {
      ...ar.expiry,
      autoCaptureActive:
        '\u062c\u0627\u0647\u0632 \u0644\u0641\u062d\u0635 \u062a\u0627\u0631\u064a\u062e \u0627\u0644\u0635\u0644\u0627\u062d\u064a\u0629. \u0627\u0636\u063a\u0637 \u0644\u0644\u0627\u0644\u062a\u0642\u0627\u0637.',
      autoCaptureHint:
        '\u0648\u062c\u0647 \u0627\u0644\u0643\u0627\u0645\u064a\u0631\u0627 \u0646\u062d\u0648 \u062a\u0627\u0631\u064a\u062e \u0627\u0644\u0635\u0644\u0627\u062d\u064a\u0629 \u0623\u0648 \u0639\u0628\u0627\u0631\u0629 EXP\u060c \u062b\u0645 \u0627\u0636\u063a\u0637 \u0639\u0644\u0649 \u0627\u0644\u0634\u0627\u0634\u0629 \u0623\u0648 \u0632\u0631 \u0627\u0644\u0627\u0644\u062a\u0642\u0627\u0637 \u0644\u0628\u062f\u0621 \u062a\u062d\u0644\u064a\u0644 \u0633\u0631\u064a\u0639.',
      warning: '\u064a\u0646\u062a\u0647\u064a \u0642\u0631\u064a\u0628\u0627',
      liveModeActive: '\u0641\u062d\u0635 \u064a\u062f\u0648\u064a \u0644\u062a\u0627\u0631\u064a\u062e \u0627\u0644\u0635\u0644\u0627\u062d\u064a\u0629',
      liveModeHint:
        '\u0648\u062c\u0647 \u0627\u0644\u0643\u0627\u0645\u064a\u0631\u0627 \u0627\u0644\u062e\u0644\u0641\u064a\u0629 \u0646\u062d\u0648 \u062a\u0627\u0631\u064a\u062e \u0627\u0644\u0635\u0644\u0627\u062d\u064a\u0629 \u0623\u0648 \u0639\u0628\u0627\u0631\u0629 EXP\u060c \u062b\u0645 \u0627\u0644\u0645\u0633 \u0627\u0644\u0634\u0627\u0634\u0629 \u0623\u0648 \u0632\u0631 \u0627\u0644\u0627\u0644\u062a\u0642\u0627\u0637 \u0644\u0628\u062f\u0621 \u0627\u0644\u062a\u062d\u0644\u064a\u0644.',
      latestUpdate: '\u0622\u062e\u0631 \u0641\u062d\u0635',
    },
    voiceAssistant: {
      ...ar.voiceAssistant,
      title: 'المساعد الصوتي الذكي',
      subtitle:
        'اضغط مطولا على الميكروفون وتحدث بالعربية أو الفرنسية أو الإنجليزية، وسيحوّل التطبيق كلامك إلى نص ثم يرد عليك صوتيا.',
      ready: 'اضغط مطولا على الميكروفون لطرح سؤالك التالي.',
      listening: 'أستمع الآن...',
      thinking: 'أفكر الآن...',
      speaking: 'أقرأ الرد الآن...',
      replyReady: 'جاهز للسؤال التالي.',
      serviceUnavailable:
        'الردود الصوتية غير متاحة حاليا. خادم الصوت الذكي لم يكتمل إعداده بعد.',
      serverSetupRequired:
        'الردود الصوتية غير متاحة حاليا. إعداد الصوت على الخادم ما زال غير مكتمل.',
      languageLabel: 'لغة رد المساعد',
      languageArabic: 'العربية',
      languageFrench: 'الفرنسية',
      languageEnglish: 'الإنجليزية',
      conversationEmptyTitle: 'ستظهر محادثتك هنا.',
      conversationEmptyBody:
        'اضغط مطولا على الميكروفون وتحدث بشكل طبيعي، ثم ستظهر الكتابة والرد مثل المحادثة.',
      resumeListening: 'جارٍ إعادة الاستماع تلقائيا...',
      stopSpeaking: 'إيقاف القراءة',
      clearConversation: 'مسح المحادثة',
      conversationCleared: 'تم مسح المحادثة.',
      permissionSettingsTitle: 'إذن الميكروفون متوقف',
      permissionSettingsBody:
        'فعّل إذن الميكروفون من الإعدادات حتى تتمكن من تسجيل صوتك.',
      openSettings: 'فتح الإعدادات',
      youLabel: 'أنت',
      assistantLabel: 'المساعد',
      statusLabel: 'الحالة',
    },
    pairing: {
      ...ar.pairing,
      title: 'الاقتران',
      identityTitle: 'Pairing Identity',
      generateCode: 'إنشاء رمز',
      enterCode: 'إدخال الرمز',
      paired: 'مقترن مع {{name}}',
      pending: 'قيد الانتظار...',
      inviteCode: 'رمز الاقتران',
      myPairingCode: 'رمز الاقتران الخاص بي',
      accountCodeTitle: 'رمز الحساب الفريد',
      accountCodeAssistantHint:
        'يتم تعيين هذا الرمز تلقائيا لحسابك للتعريف والاقتران.',
      accountCodeSecondaryHint:
        'احتفظ بهذا الرمز كمعرف احتياطي لحسابك.',
      blindIntro: 'رمزك ظاهر على الشاشة. شاركه مع المساعد.',
      assistantIntro: 'أدخل رمز الاقتران الخاص بالمستخدم.',
      voiceCode: 'رمز الاقتران الخاص بك هو {{code}}',
      uniqueCodeAnnouncement: 'رمز الاقتران الفريد الخاص بك هو {{code}}. يرجى مشاركته مع مساعدك لربط الحسابين.',
      uniqueCodeInstructions: 'شارك هذا الرمز مع مساعدك لربط الحسابين.',
      codeReady: 'الرمز جاهز',
      codeUnavailable: 'رمز الاقتران غير متاح',
      waitingForAssistant: 'في انتظار المساعد',
      submitCode: 'ربط الحساب',
      speakCode: 'قراءة الرمز',
      continueAfterCode: 'متابعة',
      continueToHome: 'متابعة إلى الرئيسية',
      success: 'تم الاقتران بنجاح.',
      failed: 'تعذر إتمام الاقتران.',
      invalidCode: 'أدخل رمز اقتران صالحا.',
      activePairing: 'اقتران نشط',
      codeAccessibilityLabel: 'رمز الاقتران {{code}}',
      inputAccessibilityLabel: 'حقل رمز الاقتران',
    },
    permissions: {
      ...ar.permissions,
      title: 'أذونات الوصول',
      subtitle: 'اسمح بهذه الأذونات لتفعيل الكاميرا والصوت وتنبيهات السلامة.',
      cameraReason: 'الكاميرا مطلوبة لاكتشاف الأشياء والقراءة.',
      microphoneReason: 'الميكروفون مطلوب للأوامر الصوتية والمكالمات.',
      locationReason: 'الموقع مطلوب للتنبيهات والملاحة.',
      requestOne: 'السماح ب {{permission}}',
      grantAll: 'السماح للجميع',
      continueToApp: 'متابعة',
      allGranted: 'تم منح الأذونات.',
      saved: 'تم حفظ الأذونات.',
    },
    onboarding: {
      ...ar.onboarding,
      languageSubtitle: 'يمكنك تغييرها لاحقا من الإعدادات.',
      languagePrompt: 'اختر لغتك للمتابعة.',
      languageOptionHint: 'اختر هذه اللغة',
      languageSelected: 'تم اختيار {{language}}',
      modeSubtitle: 'اختر التجربة المناسبة لاحتياجاتك.',
      modePrompt: 'اختر وضع الاستخدام.',
      modeOptionHint: 'اختر هذا الوضع',
      modeActivated: 'تم تفعيل {{mode}}',
    },
  },
} as const;

export function isSupportedLanguage(value: unknown): value is LanguageCode {
  return supportedLanguages.includes(value as LanguageCode);
}

function getByPath(source: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((current, segment) => {
    if (current && typeof current === 'object' && segment in current) {
      return (current as Record<string, unknown>)[segment];
    }

    return undefined;
  }, source);
}

function interpolate(value: string, options?: TranslationOptions): string {
  if (!options) {
    return value;
  }

  return value.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, token: string) => {
    const replacement = options[token];
    return replacement === null || replacement === undefined ? '' : String(replacement);
  });
}

export function hasTranslationKey(key: string, language: LanguageCode = 'en'): boolean {
  return (
    getByPath(translations[language], key) !== undefined ||
    getByPath(translations.en, key) !== undefined
  );
}

export function translate(
  key: string,
  language: LanguageCode = 'en',
  options?: TranslationOptions
): string {
  const requestedLanguage = options?.lng ?? language;
  const safeLanguage = isSupportedLanguage(requestedLanguage) ? requestedLanguage : 'en';
  const value =
    getByPath(translations[safeLanguage], key) ??
    getByPath(translations.en, key) ??
    options?.defaultValue;

  if (typeof value === 'string') {
    return interpolate(value, options);
  }

  if (value === undefined || value === null) {
    return key;
  }

  return String(value);
}

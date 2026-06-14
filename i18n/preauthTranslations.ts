export const preAuthTranslations = {
  en: {
    common: {
      stepLabel: 'Step {{step}} of {{total}}',
      stepHint: 'Shows your progress through the required language, mode, and sign-up steps.',
      titleHint: 'Screen title for the current registration step.',
      subtitleHint: 'Explains what happens on this registration step.',
      optionTitleHint: 'Option title.',
      optionDescriptionHint: 'Option description.',
    },
    language: {
      title: 'Choose language',
      subtitle:
        'This language will be saved for the interface, voice guidance, and future authentication screens.',
      voiceIntro:
        'Choose your language. This language will be used for the interface and voice guidance.',
      selectedSpeech: '{{language}} selected. Opening sign in.',
      optionHint: 'Saves this language and opens sign in.',
      options: {
        fr: {
          label: 'French',
          description: 'Interface and voice guidance in French.',
          accessibilityLabel: 'Select French',
        },
        en: {
          label: 'English',
          description: 'Interface and voice guidance in English.',
          accessibilityLabel: 'Select English',
        },
        ar: {
          label: 'Arabic',
          description: 'Interface and voice guidance in Arabic.',
          accessibilityLabel: 'Select Arabic',
        },
      },
    },
    mode: {
      title: 'Choose mode',
      subtitle:
        'VisioGuard adapts registration, speech, contrast, and the first dashboard to this role.',
      voiceIntro:
        'Choose Blind, Visually Impaired, or Assistant mode. This changes the next screens.',
      continue: 'Continue',
      continueHint: 'Saves selected mode and opens sign up.',
      selectOptionLabel: 'Select {{mode}} mode',
      optionHint: 'Saves this mode locally and adapts the authentication screens.',
      selectedSpeech: '{{mode}} mode selected.',
      options: {
        blind: {
          title: 'Blind',
          description:
            'Voice-first flow with spoken guidance, haptics, and simple high-contrast actions.',
        },
        low_vision: {
          title: 'Visually Impaired',
          description:
            'Large text, strong contrast, and clear touch targets for easier reading.',
        },
        assistant: {
          title: 'Assistant',
          description: 'Dashboard mode for pairing, alert monitoring, and support calls.',
        },
      },
    },
    auth: {
      modeNames: {
        blind: 'Blind',
        low_vision: 'Visually Impaired',
        assistant: 'Assistant',
      },
      registerTitle: '{{mode}} sign up',
      registerSubtitle:
        'Language: {{language}}. Your account will be created as {{mode}}.',
      loginTitle: '{{mode}} login',
      loginSubtitle:
        'Language: {{language}}. Sign in to continue with your saved profile.',
      registerVoiceIntro:
        'Create your account. Your selected language and mode will be saved with your profile.',
      loginVoiceIntro: 'Sign in to continue with your saved VisioGuard profile.',
      selectedLanguage: 'Selected language',
      selectedMode: 'Selected mode',
      registerSelectionSummary:
        'Selected language {{language}}. Selected mode {{mode}}.',
      socialDivider: 'or',
      labels: {
        fullName: 'Full name',
        email: 'Email address',
        password: 'Password',
        confirmPassword: 'Confirm password',
      },
      placeholders: {
        fullName: 'Full name',
        email: 'email@example.com',
        password: 'Password',
        confirmPassword: 'Confirm password',
      },
      hints: {
        fullNameLabel: 'Label for the full name field.',
        emailLabel: 'Label for the email field.',
        passwordLabel: 'Label for the password field.',
        confirmPasswordLabel: 'Label for the password confirmation field.',
        fullNameInput: 'Enter your full name.',
        emailInput: 'Enter the email address for this account.',
        passwordInput: 'Enter a password with at least six characters.',
        loginPasswordInput: 'Enter your password.',
        confirmPasswordInput: 'Re-enter the same password.',
      },
      actions: {
        createAccount: 'Create account',
        creatingAccount: 'Creating account',
        signIn: 'Sign in',
        signingIn: 'Signing in',
        goToLogin: 'Already have an account? Log in.',
        goToRegister: 'Need an account? Sign up.',
        forgotPassword: 'Forgot password?',
        continueWithGoogle: 'Continue with Google',
        continueWithICloud: 'Continue with iCloud',
        changeLanguage: 'Change language.',
        changeLanguageMode: 'Change language or mode.',
      },
      actionHints: {
        createAccount: 'Creates your account with the selected language and mode.',
        signIn: 'Signs in and opens your mode-specific home screen.',
        goToLogin: 'Opens the login screen instead of creating a new account.',
        goToRegister: 'Opens the sign up screen.',
        forgotPassword: 'Opens the password reset flow.',
        continueWithGoogle: 'Signs in or creates your account with Google.',
        continueWithICloud: 'Signs in or creates your account with iCloud.',
        changeLanguage: 'Opens language selection before sign in.',
        changeLanguageMode: 'Opens language selection before authentication.',
      },
      accessibility: {
        confirmPasswordShow: 'Show confirm password',
        confirmPasswordHide: 'Hide confirm password',
      },
      alerts: {
        missingTitle: 'Missing information',
        missingRegister: 'Complete every field before creating the account.',
        missingLogin: 'Enter both email and password.',
        passwordMismatchTitle: 'Password mismatch',
        passwordMismatch: 'Password and confirmation must match.',
        signUpFailed: 'Sign up failed',
        loginFailed: 'Login failed',
        unableCreate: 'Unable to create account.',
        unableSignIn: 'Unable to sign in.',
      },
      welcome: 'Welcome {{name}}',
    },
  },
  fr: {
    common: {
      stepLabel: 'Etape {{step}} sur {{total}}',
      stepHint: "Indique votre progression dans les etapes obligatoires langue, mode et inscription.",
      titleHint: "Titre de l'ecran pour cette etape d'inscription.",
      subtitleHint: "Explique ce qui se passe dans cette etape d'inscription.",
      optionTitleHint: "Titre de l'option.",
      optionDescriptionHint: "Description de l'option.",
    },
    language: {
      title: 'Choisir la langue',
      subtitle:
        "Cette langue sera enregistree pour l'interface, le guidage vocal et les prochains ecrans d'authentification.",
      voiceIntro:
        "Choisissez votre langue. Elle sera utilisee pour l'interface et le guidage vocal.",
      selectedSpeech: '{{language}} selectionnee. Ouverture de la connexion.',
      optionHint: 'Enregistre cette langue et ouvre la connexion.',
      options: {
        fr: {
          label: 'Francais',
          description: 'Interface et guidage vocal en francais.',
          accessibilityLabel: 'Choisir le francais',
        },
        en: {
          label: 'Anglais',
          description: 'Interface et guidage vocal en anglais.',
          accessibilityLabel: "Choisir l'anglais",
        },
        ar: {
          label: 'Arabe',
          description: 'Interface et guidage vocal en arabe.',
          accessibilityLabel: "Choisir l'arabe",
        },
      },
    },
    mode: {
      title: 'Choisir le mode',
      subtitle:
        "VisioGuard adapte l'inscription, la voix, le contraste et le premier tableau de bord a ce role.",
      voiceIntro:
        'Choisissez le mode Aveugle, Malvoyant ou Assistant. Cela adapte les prochains ecrans.',
      continue: 'Continuer',
      continueHint: "Enregistre le mode selectionne et ouvre l'inscription.",
      selectOptionLabel: 'Choisir le mode {{mode}}',
      optionHint:
        "Enregistre ce mode localement et adapte les ecrans d'authentification.",
      selectedSpeech: 'Mode {{mode}} selectionne.',
      options: {
        blind: {
          title: 'Aveugle',
          description:
            'Parcours vocal avec guidage parle, retours haptiques et actions simples tres contrastees.',
        },
        low_vision: {
          title: 'Malvoyant',
          description:
            'Texte agrandi, contraste fort et zones tactiles claires pour faciliter la lecture.',
        },
        assistant: {
          title: 'Assistant',
          description:
            "Tableau de bord pour l'appairage, le suivi des alertes et les appels d'assistance.",
        },
      },
    },
    auth: {
      modeNames: {
        blind: 'Aveugle',
        low_vision: 'Malvoyant',
        assistant: 'Assistant',
      },
      registerTitle: 'Inscription {{mode}}',
      registerSubtitle:
        'Langue : {{language}}. Votre compte sera cree en mode {{mode}}.',
      loginTitle: 'Connexion {{mode}}',
      loginSubtitle:
        'Langue : {{language}}. Connectez-vous pour continuer avec votre profil.',
      registerVoiceIntro:
        'Creez votre compte. La langue et le mode choisis seront enregistres avec votre profil.',
      loginVoiceIntro:
        'Connectez-vous pour continuer avec votre profil VisioGuard.',
      selectedLanguage: 'Langue choisie',
      selectedMode: 'Mode choisi',
      registerSelectionSummary:
        'Langue choisie {{language}}. Mode choisi {{mode}}.',
      socialDivider: 'ou',
      labels: {
        fullName: 'Nom complet',
        email: 'Adresse email',
        password: 'Mot de passe',
        confirmPassword: 'Confirmer le mot de passe',
      },
      placeholders: {
        fullName: 'Nom complet',
        email: 'email@exemple.com',
        password: 'Mot de passe',
        confirmPassword: 'Confirmer le mot de passe',
      },
      hints: {
        fullNameLabel: 'Libelle du champ nom complet.',
        emailLabel: 'Libelle du champ email.',
        passwordLabel: 'Libelle du champ mot de passe.',
        confirmPasswordLabel: 'Libelle du champ confirmation du mot de passe.',
        fullNameInput: 'Saisissez votre nom complet.',
        emailInput: "Saisissez l'adresse email de ce compte.",
        passwordInput: 'Saisissez un mot de passe avec au moins six caracteres.',
        loginPasswordInput: 'Saisissez votre mot de passe.',
        confirmPasswordInput: 'Saisissez a nouveau le meme mot de passe.',
      },
      actions: {
        createAccount: 'Creer le compte',
        creatingAccount: 'Creation du compte',
        signIn: 'Se connecter',
        signingIn: 'Connexion',
        goToLogin: 'Vous avez deja un compte ? Connectez-vous.',
        goToRegister: 'Besoin d’un compte ? Inscrivez-vous.',
        forgotPassword: 'Mot de passe oublie ?',
        continueWithGoogle: 'Continuer avec Google',
        continueWithICloud: 'Continuer avec iCloud',
        changeLanguage: 'Changer la langue.',
        changeLanguageMode: 'Changer la langue ou le mode.',
      },
      actionHints: {
        createAccount: 'Cree votre compte avec la langue et le mode choisis.',
        signIn: "Connecte et ouvre l'accueil adapte a votre mode.",
        goToLogin: 'Ouvre la connexion au lieu de creer un compte.',
        goToRegister: "Ouvre l'ecran d'inscription.",
        forgotPassword: 'Ouvre la reinitialisation du mot de passe.',
        continueWithGoogle: 'Connecte ou cree votre compte avec Google.',
        continueWithICloud: 'Connecte ou cree votre compte avec iCloud.',
        changeLanguage: 'Ouvre le choix de la langue avant la connexion.',
        changeLanguageMode:
          "Ouvre le choix de la langue avant l'authentification.",
      },
      accessibility: {
        confirmPasswordShow: 'Afficher la confirmation du mot de passe',
        confirmPasswordHide: 'Masquer la confirmation du mot de passe',
      },
      alerts: {
        missingTitle: 'Informations manquantes',
        missingRegister: 'Completez tous les champs avant de creer le compte.',
        missingLogin: "Saisissez l'email et le mot de passe.",
        passwordMismatchTitle: 'Mots de passe differents',
        passwordMismatch: 'Le mot de passe et la confirmation doivent correspondre.',
        signUpFailed: 'Inscription impossible',
        loginFailed: 'Connexion impossible',
        unableCreate: 'Impossible de creer le compte.',
        unableSignIn: 'Impossible de se connecter.',
      },
      welcome: 'Bienvenue {{name}}',
    },
  },
  ar: {
    common: {
      stepLabel: 'الخطوة {{step}} من {{total}}',
      stepHint: 'يعرض تقدمك في الخطوات الإلزامية: اللغة والوضع وإنشاء الحساب.',
      titleHint: 'عنوان الشاشة لهذه الخطوة.',
      subtitleHint: 'يوضح ما سيحدث في هذه الخطوة.',
      optionTitleHint: 'عنوان الخيار.',
      optionDescriptionHint: 'وصف الخيار.',
    },
    language: {
      title: 'اختر اللغة',
      subtitle:
        'سيتم حفظ هذه اللغة للواجهة والإرشاد الصوتي وشاشات المصادقة القادمة.',
      voiceIntro:
        'اختر لغتك. سيتم استخدامها للواجهة والإرشاد الصوتي.',
      selectedSpeech: 'تم اختيار {{language}}. سيتم فتح تسجيل الدخول.',
      optionHint: 'يحفظ هذه اللغة ويفتح تسجيل الدخول.',
      options: {
        fr: {
          label: 'الفرنسية',
          description: 'واجهة وإرشاد صوتي باللغة الفرنسية.',
          accessibilityLabel: 'اختر الفرنسية',
        },
        en: {
          label: 'الإنجليزية',
          description: 'واجهة وإرشاد صوتي باللغة الإنجليزية.',
          accessibilityLabel: 'اختر الإنجليزية',
        },
        ar: {
          label: 'العربية',
          description: 'واجهة وإرشاد صوتي باللغة العربية.',
          accessibilityLabel: 'اختر العربية',
        },
      },
    },
    mode: {
      title: 'اختر الوضع',
      subtitle:
        'يعدل VisioGuard التسجيل والصوت والتباين ولوحة البداية حسب هذا الدور.',
      voiceIntro:
        'اختر وضع المكفوف أو ضعيف البصر أو المساعد. سيغير ذلك الشاشات التالية.',
      continue: 'متابعة',
      continueHint: 'يحفظ الوضع المختار ويفتح التسجيل.',
      selectOptionLabel: 'اختر وضع {{mode}}',
      optionHint: 'يحفظ هذا الوضع محليا ويعدل شاشات المصادقة.',
      selectedSpeech: 'تم اختيار وضع {{mode}}.',
      options: {
        blind: {
          title: 'مكفوف',
          description:
            'مسار صوتي أولا مع إرشاد منطوق واهتزازات وإجراءات بسيطة عالية التباين.',
        },
        low_vision: {
          title: 'ضعيف البصر',
          description:
            'نص كبير وتباين قوي وأهداف لمس واضحة لتسهيل القراءة.',
        },
        assistant: {
          title: 'مساعد',
          description: 'لوحة متابعة للاقتران ومراقبة التنبيهات ومكالمات الدعم.',
        },
      },
    },
    auth: {
      modeNames: {
        blind: 'مكفوف',
        low_vision: 'ضعيف البصر',
        assistant: 'مساعد',
      },
      registerTitle: 'تسجيل {{mode}}',
      registerSubtitle:
        'اللغة: {{language}}. سيتم إنشاء حسابك بوضع {{mode}}.',
      loginTitle: 'دخول {{mode}}',
      loginSubtitle:
        'اللغة: {{language}}. سجل الدخول للمتابعة بملفك المحفوظ.',
      registerVoiceIntro:
        'أنشئ حسابك. سيتم حفظ اللغة والوضع المختارين في ملفك.',
      loginVoiceIntro:
        'سجل الدخول للمتابعة بملف VisioGuard المحفوظ.',
      selectedLanguage: 'اللغة المختارة',
      selectedMode: 'الوضع المختار',
      registerSelectionSummary:
        'اللغة المختارة {{language}}. الوضع المختار {{mode}}.',
      labels: {
        fullName: 'الاسم الكامل',
        email: 'البريد الإلكتروني',
        password: 'كلمة المرور',
        confirmPassword: 'تأكيد كلمة المرور',
      },
      placeholders: {
        fullName: 'الاسم الكامل',
        email: 'email@example.com',
        password: 'كلمة المرور',
        confirmPassword: 'تأكيد كلمة المرور',
      },
      hints: {
        fullNameLabel: 'تسمية حقل الاسم الكامل.',
        emailLabel: 'تسمية حقل البريد الإلكتروني.',
        passwordLabel: 'تسمية حقل كلمة المرور.',
        confirmPasswordLabel: 'تسمية حقل تأكيد كلمة المرور.',
        fullNameInput: 'أدخل اسمك الكامل.',
        emailInput: 'أدخل البريد الإلكتروني لهذا الحساب.',
        passwordInput: 'أدخل كلمة مرور من ستة أحرف على الأقل.',
        loginPasswordInput: 'أدخل كلمة المرور.',
        confirmPasswordInput: 'أعد إدخال كلمة المرور نفسها.',
      },
      actions: {
        createAccount: 'إنشاء الحساب',
        creatingAccount: 'جار إنشاء الحساب',
        signIn: 'تسجيل الدخول',
        signingIn: 'جار تسجيل الدخول',
        goToLogin: 'لديك حساب؟ سجل الدخول.',
        goToRegister: 'تحتاج إلى حساب؟ سجل الآن.',
        forgotPassword: 'نسيت كلمة المرور؟',
        continueWithGoogle: 'المتابعة بحساب Google',
        continueWithICloud: 'المتابعة بحساب iCloud',
        changeLanguage: 'تغيير اللغة.',
        changeLanguageMode: 'تغيير اللغة أو الوضع.',
      },
      actionHints: {
        createAccount: 'ينشئ حسابك باللغة والوضع المختارين.',
        signIn: 'يسجل الدخول ويفتح الصفحة المناسبة لوضعك.',
        goToLogin: 'يفتح شاشة تسجيل الدخول بدلا من إنشاء حساب جديد.',
        goToRegister: 'يفتح شاشة التسجيل.',
        forgotPassword: 'يفتح مسار إعادة تعيين كلمة المرور.',
        continueWithGoogle: 'يسجل الدخول أو ينشئ الحساب بحساب Google.',
        continueWithICloud: 'يسجل الدخول أو ينشئ الحساب بحساب iCloud.',
        changeLanguage: 'يفتح اختيار اللغة قبل تسجيل الدخول.',
        changeLanguageMode: 'يفتح اختيار اللغة قبل المصادقة.',
      },
      accessibility: {
        confirmPasswordShow: 'إظهار تأكيد كلمة المرور',
        confirmPasswordHide: 'إخفاء تأكيد كلمة المرور',
      },
      alerts: {
        missingTitle: 'معلومات ناقصة',
        missingRegister: 'أكمل كل الحقول قبل إنشاء الحساب.',
        missingLogin: 'أدخل البريد الإلكتروني وكلمة المرور.',
        passwordMismatchTitle: 'كلمتا المرور غير متطابقتين',
        passwordMismatch: 'يجب أن تتطابق كلمة المرور مع التأكيد.',
        signUpFailed: 'فشل التسجيل',
        loginFailed: 'فشل تسجيل الدخول',
        unableCreate: 'تعذر إنشاء الحساب.',
        unableSignIn: 'تعذر تسجيل الدخول.',
      },
      welcome: 'مرحبا {{name}}',
    },
  },
} as const;

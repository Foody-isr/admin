export type Language = 'fr' | 'en' | 'he';
export const languages: Language[] = ['fr', 'en', 'he'];
export type Call = <T>(path: string, method?: string, body?: unknown) => Promise<T>;
export interface Block {
  type: string;
  text?: string;
  align?: string;
  color?: string;
  font?: string;
  link?: string;
  image?: string;
  size?: number;
  bold?: boolean;
  italic?: boolean;
}
export interface Document {
  subject: string;
  preview: string;
  font: string;
  color: string;
  accent: string;
  background: string;
  radius: number;
  blocks: Block[];
}
export interface Design {
  id: number;
  revision: number;
  published: number;
  active: boolean;
  name: string;
  kind: string;
  locale: Language;
}
export interface Version {
  id: number;
  revision: number;
  created_at: string;
}
export interface Draft extends Design {
  document: Document;
}
export interface Mailbox {
  provider: string;
  name: string;
  address: string;
  host?: string;
  port?: string;
}
export interface Variable {
  key: string;
  label: string;
  example: string;
}
export interface Trigger {
  kind: string;
  when: string;
  language?: Language;
  required: string;
  manual: boolean;
  restaurant: boolean;
  fallback?: string;
  fields: Variable[];
}
export interface Settings {
  triggers: Trigger[];
  designs: Design[];
  restaurant?: string;
  locale?: Language;
  sender?: Mailbox;
  pending?: string;
  can_connect: boolean;
  smtp_hosts: string[];
  google: boolean;
  microsoft: boolean;
  system_available: boolean;
}
export interface Preview {
  html: string;
  subject: string;
  text: string;
}
export const fonts = ['Arial', 'Georgia', 'Verdana', 'Times', 'Trebuchet', 'Courier'];
export const editable = ['title', 'text', 'image', 'logo', 'button', 'divider', 'signature'];
// The same dictionary is shared by both portals. Template language is independent of the editor language.
const copy: Record<string, [string, string, string]> = {
  sendingAccount: ['Compte d’envoi', 'Sending account', 'חשבון שליחה'],
  linked: ['Connecté', 'Connected', 'מחובר'],
  byDefault: ['Par défaut', 'Default', 'ברירת מחדל'],
  unavailable: ['Indisponible', 'Unavailable', 'לא זמין'],
  changeAccount: ['Changer de compte', 'Change account', 'החלפת חשבון'],
  cancelVerification: ['Annuler la vérification', 'Cancel verification', 'ביטול האימות'],
  disconnectHint: [
    'Foody reprendra les envois du restaurant. Cette adresse sera déconnectée du restaurant.',
    'Foody will resume sending for the restaurant. This mailbox will be disconnected.',
    'Foody תחזור לשלוח בשם המסעדה. הכתובת הבאה תנותק מהמסעדה.',
  ],
  cancelPending: [
    'Le code envoyé à cette adresse ne sera plus valide.',
    'The code sent to this address will no longer be valid.',
    'קוד האימות שנשלח לכתובת זו לא יהיה תקף עוד.',
  ],
  verifyAddress: ['Vérifier l’adresse', 'Verify the address', 'אימות הכתובת'],
  provider: ['Service de messagerie', 'Email provider', 'ספק הדואר'],
  continueGoogle: ['Continuer avec Google', 'Continue with Google', 'המשך עם Google'],
  continueMicrosoft: ['Continuer avec Microsoft', 'Continue with Microsoft', 'המשך עם Microsoft'],
  oauthHint: [
    'Choisissez une adresse chez votre fournisseur et autorisez Foody à envoyer des e-mails. Le compte actuel reste actif jusqu’à la fin de la connexion.',
    'Choose an address with your provider and allow Foody to send email. Your current sender stays active until you finish connecting.',
    'יש לבחור כתובת אצל הספק ולאפשר ל־Foody לשלוח הודעות. החשבון הנוכחי יישאר פעיל עד לסיום החיבור.',
  ],
  restaurantSends: [
    'Les confirmations de commande, les commandes fournisseurs et les plannings de livraison partent du compte d’envoi.',
    'Order confirmations, supplier orders and delivery schedules use the sending account.',
    'אישורי הזמנה, הזמנות מספקים ולוחות משלוחים נשלחים מחשבון השליחה.',
  ],
  chooseBlock: ['Choisir un bloc', 'Select a block', 'בחירת רכיב'],
  searchPlaceholder: ['Modèle ou déclencheur…', 'Template or trigger…', 'תבנית או אירוע שליחה…'],
  searchLibrary: [
    'Rechercher un modèle ou un déclencheur',
    'Search templates or triggers',
    'חיפוש תבנית או אירוע שליחה',
  ],
  noMatches: [
    'Aucun résultat pour cette recherche.',
    'No results for this search.',
    'לא נמצאו תוצאות לחיפוש זה.',
  ],
  clearSearch: ['Effacer la recherche', 'Clear search', 'ניקוי החיפוש'],
  starters: ['Modèles de départ', 'Starter templates', 'תבניות להתחלה'],
  openEditor: ['Ouvrir l’éditeur', 'Open editor', 'פתיחת העורך'],
  recipient: ['Destinataire', 'Recipient', 'נמען'],
  sendTest: ['Envoyer le test', 'Send test', 'שליחת הבדיקה'],
  testInfo: [
    'Ce test utilise des données d’exemple. Seule votre adresse de connexion le recevra.',
    'This test uses sample data and goes only to your sign-in address.',
    'הבדיקה כוללת נתוני דוגמה ותישלח רק לכתובת החשבון שלך.',
  ],
  signedInAddress: ['Votre adresse de connexion', 'Your sign-in address', 'כתובת החשבון שלך'],
  clearedLive: [
    'Cette version cessera d’être utilisée pour les prochains envois. Vous pourrez la republier.',
    'Future messages will no longer use this version. You can publish it again.',
    'הודעות חדשות לא ישתמשו עוד בגרסה זו. ניתן לפרסם אותה שוב.',
  ],
  selectedBlock: ['Bloc', 'Block', 'רכיב'],
  structure: ['Structure', 'Layout', 'מבנה'],
  updating: ['Actualisation…', 'Updating…', 'מעדכן…'],
  triggers: ['Déclencheurs', 'Triggers', 'אירועי שליחה'],
  triggerTitle: ['Quand cet e-mail est-il envoyé ?', 'When is this email sent?', 'מתי הודעה זו נשלחת?'],
  customize: ['Personnaliser', 'Customize', 'התאמה אישית'],
  defaultMail: ['Modèle par défaut', 'Default template', 'תבנית ברירת מחדל'],
  fallbackModel: ['En l’absence de modèle publié', 'Without a published template', 'ללא תבנית שפורסמה'],
  other: ['À savoir', 'Good to know', 'כדאי לדעת'],
  outside: [
    'Summit et, selon la configuration de Verifone, Invoice4U envoient leurs propres documents. Le partage manuel d’un reçu ouvre la messagerie de l’appareil. Ces envois ont leur propre mise en page.',
    'Summit and, depending on the Verifone configuration, Invoice4U send their own documents. Manually sharing a receipt opens the device’s email app. These messages use their own layout.',
    'Summit ובהתאם להגדרות Verifone גם Invoice4U שולחים מסמכים ישירות. שיתוף ידני של קבלה פותח את יישום הדואר במכשיר. להודעות אלו עיצוב משלהן.',
  ],
  testTrigger: [
    'M’envoyer un test utilise le modèle ouvert et votre adresse de connexion.',
    'Send me a test uses the open template and your sign-in address.',
    'שליחת בדיקה משתמשת בתבנית הפתוחה ובכתובת החשבון שלך.',
  ],
  foodyEmails: ['E-mails de Foody', 'Foody emails', 'הודעות דואר של Foody'],
  restaurantEmails: ['E-mails du restaurant', 'Restaurant emails', 'דואר המסעדה'],
  foodyIntro: [
    'Plans, abonnements, relations commerciales et comptes Foody.',
    'Plans, subscriptions, business contacts and Foody accounts.',
    'מסלולים, מנויים, קשרי לקוחות וחשבונות Foody.',
  ],
  operations: ['Commandes et livraisons', 'Orders and deliveries', 'הזמנות ומשלוחים'],
  customerAccounts: ['Comptes clients du restaurant', 'Restaurant customer accounts', 'חשבונות לקוחות המסעדה'],
  restaurantTeam: ['Équipe et expéditeur', 'Team and sender', 'צוות ושולח'],
  plans: ['Plans et facturation Foody', 'Foody plans and billing', 'מסלולים וחיוב של Foody'],
  onboarding: [
    'Ouverture de comptes et offres Foody',
    'Foody onboarding and offers',
    'פתיחת חשבונות והצעות Foody',
  ],
  sales: ['Demandes commerciales', 'Sales enquiries', 'פניות מכירה'],
  identity: ['Sécurité des comptes Foody', 'Foody account security', 'אבטחת חשבונות Foody'],
  identityHint: [
    'Ces comptes sont communs à plusieurs établissements. Les codes et liens de sécurité sont générés par Foody.',
    'Accounts can be used across multiple venues. Foody generates the security codes and links.',
    'החשבונות משמשים במספר עסקים. הקודים והקישורים המאובטחים נוצרים על ידי Foody.',
  ],
  reusable: ['Modèles réutilisables', 'Reusable designs', 'תבניות לשימוש חוזר'],
  foody_newsletter: ['Newsletter Foody', 'Foody newsletter', 'ניוזלטר Foody'],
  foody_custom: ['Modèle libre Foody', 'Foody custom template', 'תבנית חופשית של Foody'],
  branch_manager: ['Ouverture de succursale · Responsable', 'Branch opening · Manager', 'פתיחת סניף · מנהל'],
  searchVars: ['Chercher une variable', 'Find a variable', 'חיפוש משתנה'],
  searchHint: ['Nom, date, commande…', 'Name, date, order…', 'שם, תאריך, הזמנה…'],
  fields: ['Variables disponibles', 'Available variables', 'משתנים זמינים'],
  missing: ['Texte si la donnée manque', 'Text if missing', 'טקסט אם אין נתון'],
  optional: ['Facultatif', 'Optional', 'לא חובה'],
  examples: [
    'Exemples fictifs. Un champ absent reste vide sans texte de remplacement.',
    'Fictional examples. Missing values are blank unless you add fallback text.',
    'דוגמאות להמחשה. ערך חסר יישאר ריק אם לא יוגדר טקסט חלופי.',
  ],
  noneFound: ['Aucune variable trouvée', 'No variables found', 'לא נמצאו משתנים'],
  actionLabel: ['Texte du bouton sécurisé', 'Secure button label', 'טקסט הכפתור המאובטח'],
  fieldHint: [
    'Cliquez sur un bloc dans l’aperçu pour le modifier.',
    'Select a block in the preview to edit it.',
    'בחרו רכיב בתצוגה כדי לערוך אותו.',
  ],
  contact: ['Formulaire de contact Foody', 'Foody contact form', 'טופס יצירת קשר של Foody'],
  mailbox: ['Vérification de la boîte SMTP', 'SMTP mailbox verification', 'אימות תיבת SMTP'],
  mfa_setup: [
    'Activation de la double authentification',
    'Two-factor authentication setup',
    'הגדרת אימות דו־שלבי',
  ],
  billing_upgrade: ['Changement d’offre', 'Plan upgrade', 'שדרוג מנוי'],
  billing_renewal: ['Renouvellement d’abonnement', 'Subscription renewal', 'חידוש מנוי'],
  billing_invoice: ['Facture d’abonnement', 'Subscription invoice', 'חשבונית מנוי'],
  billing_resend: ['Renvoi de facture', 'Invoice resend', 'שליחת חשבונית חוזרת'],
  leadText: [
    '{{client}} · {{email}} · {{telephone}}',
    '{{client}} · {{email}} · {{telephone}}',
    '{{client}} · {{email}} · {{telephone}}',
  ],
  leadDetails: [
    '{{entreprise}} · {{secteur}} · {{commandes_mensuelles}} commandes par mois',
    '{{entreprise}} · {{secteur}} · {{commandes_mensuelles}} monthly orders',
    '{{entreprise}} · {{secteur}} · {{commandes_mensuelles}} הזמנות בחודש',
  ],
  mailboxText: [
    'Saisissez le code dans les paramètres e-mail pour activer {{email}}.',
    'Enter this code in email settings to activate {{email}}.',
    'להפעלת {{email}} הזינו את הקוד בהגדרות הדואר.',
  ],
  emails: ['E-mails', 'Emails', 'דואר אלקטרוני'],
  models: ['Modèles', 'Templates', 'תבניות'],
  sender: ['Expéditeur', 'Sender', 'שולח'],
  edit: ['Modifier', 'Edit', 'עריכה'],
  new: ['Créer un modèle', 'New template', 'תבנית חדשה'],
  names: ['Nom interne', 'Internal name', 'שם פנימי'],
  language: ['Langue du mail', 'Email language', 'שפת ההודעה'],
  type: ['Type de mail', 'Message type', 'סוג הודעה'],
  active: ['Actif', 'Active', 'פעיל'],
  draft: ['Brouillon', 'Draft', 'טיוטה'],
  copy: ['Dupliquer', 'Duplicate', 'שכפול'],
  save: ['Enregistrer le brouillon', 'Save draft', 'שמירת טיוטה'],
  publish: ['Publier', 'Publish', 'פרסום'],
  restore: ['Restaurer', 'Restore', 'שחזור'],
  removeLive: ['Désactiver cette version', 'Deactivate this version', 'השבתת גרסה זו'],
  history: ['Versions publiées', 'Published versions', 'גרסאות שפורסמו'],
  test: ['M’envoyer un test', 'Send me a test', 'שליחת בדיקה אליי'],
  testOk: [
    'Mail de test accepté pour votre adresse de connexion.',
    'Test mail accepted for your sign-in address.',
    'הודעת הבדיקה התקבלה למשלוח לכתובת החשבון שלך.',
  ],
  library: ['Mes modèles', 'My templates', 'התבניות שלי'],
  empty: [
    'Commencez avec un modèle prêt à personnaliser.',
    'Start with a customizable template.',
    'אפשר להתחיל מתבנית מוכנה לעריכה.',
  ],
  cancel: ['Annuler', 'Cancel', 'ביטול'],
  close: ['Fermer', 'Close', 'סגירה'],
  apply: ['Appliquer', 'Apply', 'החלה'],
  preview: ['Aperçu', 'Preview', 'תצוגה מקדימה'],
  phone: ['Mobile', 'Mobile', 'טלפון'],
  desktop: ['Ordinateur', 'Desktop', 'מחשב'],
  plain: ['Texte brut', 'Plain text', 'טקסט פשוט'],
  subject: ['Objet', 'Subject', 'נושא'],
  pre: ['Texte d’aperçu', 'Preview text', 'טקסט תצוגה מקדימה'],
  settings: ['Message', 'Message', 'הודעה'],
  style: ['Style', 'Style', 'סגנון'],
  blocks: ['Contenu', 'Content', 'תוכן'],
  add: ['Ajouter un bloc', 'Add a block', 'הוספת רכיב'],
  next: ['Descendre', 'Move down', 'הזזה למטה'],
  previous: ['Monter', 'Move up', 'הזזה למעלה'],
  delete: ['Supprimer', 'Delete', 'מחיקה'],
  color: ['Texte', 'Text color', 'צבע טקסט'],
  bg: ['Fond', 'Background', 'רקע'],
  accent: ['Titres et boutons', 'Headings and buttons', 'כותרות וכפתורים'],
  font: ['Police', 'Font', 'גופן'],
  inherit: ['Style du modèle', 'Template style', 'סגנון התבנית'],
  bold: ['Gras', 'Bold', 'מודגש'],
  italic: ['Italique', 'Italic', 'נטוי'],
  size: ['Taille', 'Size', 'גודל'],
  width: ['Largeur', 'Width', 'רוחב'],
  radius: ['Arrondi des boutons', 'Button radius', 'עיגול כפתורים'],
  title: ['Titre', 'Heading', 'כותרת'],
  text: ['Texte', 'Text', 'טקסט'],
  signature: ['Signature', 'Signature', 'חתימה'],
  divider: ['Séparateur', 'Divider', 'קו הפרדה'],
  button: ['Bouton', 'Button', 'כפתור'],
  image: ['Image', 'Image', 'תמונה'],
  logo: ['Logo', 'Logo', 'לוגו'],
  alt: ['Texte alternatif', 'Alt text', 'טקסט חלופי'],
  link: ['Lien HTTPS', 'HTTPS link', 'קישור HTTPS'],
  alignment: ['Alignement', 'Alignment', 'יישור'],
  left: ['Gauche', 'Left', 'שמאל'],
  right: ['Droite', 'Right', 'ימין'],
  center: ['Centré', 'Center', 'מרכז'],
  details: ['Document original', 'Original document', 'מסמך מקורי'],
  action: ['Lien sécurisé', 'Secure link', 'קישור מאובטח'],
  code: ['Code à usage unique', 'One-time code', 'קוד חד־פעמי'],
  items: ['Articles et total', 'Items and total', 'פריטים וסכום'],
  unsubscribe: ['Désinscription', 'Unsubscribe', 'הסרה מרשימת התפוצה'],
  protected: [
    'Bloc obligatoire rempli par Foody à l’envoi.',
    'Required block populated by Foody at send time.',
    'רכיב חובה ש־Foody ימלא בזמן השליחה.',
  ],
  vars: ['Insérer une variable', 'Insert a variable', 'הוספת משתנה'],
  order: ['Confirmation de commande', 'Order confirmation', 'אישור הזמנה'],
  supplier: ['Commande fournisseur', 'Supplier order', 'הזמנה מספק'],
  delivery_export: ['Planning de livraison', 'Delivery schedule', 'לוח משלוחים'],
  newsletter: ['Newsletter', 'Newsletter', 'ניוזלטר'],
  custom: ['Modèle libre', 'Custom template', 'תבנית חופשית'],
  customer_signup: ['Création de compte client', 'Customer registration', 'יצירת חשבון לקוח'],
  customer_recovery: ['Mot de passe oublié du client', 'Customer password reset', 'שחזור סיסמה ללקוח'],
  customerSignupHeading: ['Confirmez votre inscription', 'Confirm your registration', 'אישור ההרשמה'],
  customerSignupSubject: [
    'Confirmez votre inscription chez {{restaurant}}',
    'Confirm your registration with {{restaurant}}',
    'אישור הרשמה אצל {{restaurant}}',
  ],
  customerRecoveryHeading: [
    'Choisissez votre nouveau mot de passe',
    'Choose a new password',
    'בחירת סיסמה חדשה',
  ],
  customerRecoverySubject: [
    'Votre mot de passe chez {{restaurant}}',
    'Your password at {{restaurant}}',
    'הסיסמה שלך אצל {{restaurant}}',
  ],
  customerSignupText: [
    'Bonjour {{prenom}}, saisissez ce code sur la boutique de {{restaurant}} pour confirmer votre adresse e-mail.',
    'Hello {{prenom}}, enter this code on the {{restaurant}} storefront to confirm your email address.',
    'שלום {{prenom}}, הזינו את הקוד באתר של {{restaurant}} לאימות כתובת הדוא״ל.',
  ],
  customerRecoveryText: [
    'Bonjour {{prenom}}, saisissez ce code sur la boutique de {{restaurant}} pour choisir votre nouveau mot de passe.',
    'Hello {{prenom}}, enter this code on the {{restaurant}} storefront to choose your new password.',
    'שלום {{prenom}}, הזינו את הקוד באתר של {{restaurant}} לבחירת סיסמה חדשה.',
  ],
  staff: ['Invitation de l’équipe', 'Staff invitation', 'הזמנה לצוות'],
  owner: ['Activation du propriétaire', 'Owner activation', 'הפעלת חשבון הבעלים'],
  access: ['Accès à une offre Foody', 'Foody offer access', 'גישה להצעת Foody'],
  reset: ['Réinitialisation du mot de passe', 'Reset password', 'איפוס סיסמה'],
  signup: ['Inscription client hors boutique', 'Global customer registration', 'הרשמת לקוח מחוץ לאתר מסעדה'],
  login: ['Connexion du client', 'Customer sign-in', 'כניסת לקוח'],
  recovery: [
    'Récupération du compte client hors boutique',
    'Global customer recovery',
    'שחזור חשבון לקוח מחוץ לאתר מסעדה',
  ],
  mfa: ['Code de connexion du personnel', 'Staff security code', 'קוד כניסה לעובד'],
  billing: ['Souscription à un plan Foody', 'Foody plan subscription', 'הצטרפות למסלול Foody'],
  previewHint: [
    'Aperçu avec des exemples. Les liens sont inactifs.',
    'Preview with sample data. Links are inactive.',
    'תצוגה עם נתוני דוגמה. הקישורים אינם פעילים.',
  ],
  draftOnly: [
    'Modèle réutilisable. Aucune diffusion de campagne.',
    'Reusable template. No campaign delivery.',
    'תבנית לשימוש חוזר. אין הפצה לרשימת תפוצה.',
  ],
  english: [
    'Ce parcours envoie actuellement en anglais.',
    'This flow currently sends in English.',
    'תהליך זה שולח כרגע באנגלית.',
  ],
  french: ['Cet export est envoyé en français.', 'This export sends in French.', 'ייצוא זה נשלח בצרפתית.'],
  fail: [
    'Impossible de terminer cette action. Vérifiez les réglages.',
    'Could not complete the action. Check your settings.',
    'לא ניתן להשלים את הפעולה. יש לבדוק את ההגדרות.',
  ],
  invalid: [
    'Vérifiez l’objet, les variables, les liens et les images.',
    'Check the subject, variables, links and images.',
    'יש לבדוק נושא, משתנים, קישורים ותמונות.',
  ],
  changed: [
    'Une nouvelle version existe. Rouvrez le modèle avant de modifier.',
    'A newer version exists. Open the template again before editing.',
    'יש גרסה חדשה. יש לפתוח שוב את התבנית לפני עריכה.',
  ],
  saved: ['Brouillon enregistré', 'Draft saved', 'הטיוטה נשמרה'],
  published: ['Modèle publié', 'Template published', 'התבנית פורסמה'],
  unpublished: ['Version désactivée', 'Version deactivated', 'הגרסה הושבתה'],
  historyHint: [
    'Version restaurée en brouillon. Publiez pour l’activer.',
    'Restored as a draft. Publish to activate.',
    'שוחזר כטיוטה. יש לפרסם להפעלה.',
  ],
  dirty: ['Modifications non enregistrées', 'Unsaved changes', 'שינויים שלא נשמרו'],
  discard: [
    'Abandonner les modifications non enregistrées ?',
    'Discard unsaved changes?',
    'לבטל את השינויים שלא נשמרו?',
  ],
  upload: ['PNG ou JPEG, 800 Ko maximum', 'PNG or JPEG, up to 800 KB', 'PNG או JPEG עד 800 ק״ב'],
  retry: ['Réessayer', 'Retry', 'ניסיון נוסף'],
  back: ['Retour', 'Back', 'חזרה'],
  loading: ['Chargement…', 'Loading…', 'בטעינה…'],
  from: ['Nom affiché', 'Display name', 'שם לתצוגה'],
  address: ['Adresse de la boîte', 'Mailbox address', 'כתובת הדואר'],
  secret: ['Mot de passe d’application SMTP', 'SMTP app password', 'סיסמת אפליקציה ל־SMTP'],
  server: ['Serveur autorisé', 'Allowed server', 'שרת מורשה'],
  verify: ['Envoyer le code', 'Send code', 'שליחת קוד'],
  activate: ['Vérifier et activer', 'Verify and activate', 'אימות והפעלה'],
  six: ['Code reçu par mail · 10 min', 'Email code · 10 min', 'קוד בדואר · 10 דקות'],
  disconnect: ['Revenir à Foody', 'Switch back to Foody', 'חזרה לשליחה דרך Foody'],
  connected: ['Expéditeur activé', 'Sender activated', 'השולח הופעל'],
  system: ['Envoi par Foody', 'Sent by Foody', 'שליחה דרך Foody'],
  ownerOnly: [
    'Seul le propriétaire peut modifier ce compte.',
    'Only the owner can change this account.',
    'רק הבעלים יכול לשנות את החשבון.',
  ],
  secure: [
    'Foody envoie les invitations de l’équipe et les codes d’inscription et de récupération des clients.',
    'Foody sends staff invitations and customer registration and recovery codes.',
    'Foody שולחת הזמנות לצוות וקודי הרשמה ושחזור ללקוחות.',
  ],
  config: [
    'Aucun fournisseur disponible. Contactez Foody.',
    'No provider is configured. Contact Foody.',
    'אין ספק מוגדר. פנו ל־Foody.',
  ],
  choose: ['Connecter un compte', 'Connect a mailbox', 'חיבור חשבון'],
  failure: [
    'Envoi non confirmé. Vérifiez la boîte avant de réessayer.',
    'Delivery unconfirmed. Check the mailbox before retrying.',
    'המשלוח לא אושר. יש לבדוק את התיבה לפני ניסיון נוסף.',
  ],
  orderSubject: [
    'Votre commande n°{{numero_commande}} est confirmée',
    'Order #{{numero_commande}} confirmed',
    'הזמנה מס׳ {{numero_commande}} אושרה',
  ],
  welcome: ['Merci, {{client}} !', 'Thank you, {{client}}!', 'תודה, {{client}}!'],
  intro: [
    'Nous avons reçu votre commande. Voici le détail.',
    'We received your order. Here are the details.',
    'קיבלנו את ההזמנה שלך. הנה הפרטים.',
  ],
  invitation: [
    '{{restaurant}} vous invite à rejoindre son équipe. Votre rôle sera « {{role}} ».',
    '{{restaurant}} invites you to join the team as {{role}}.',
    'הזמנה להצטרף לצוות {{restaurant}} בתפקיד {{role}}.',
  ],
  security: [
    'Utilisez le code ci-dessous dans Foody.',
    'Enter the following code in Foody.',
    'יש להקליד את הקוד הבא ב־Foody.',
  ],
  securityLink: [
    'Utilisez le lien ci-dessous pour continuer dans Foody.',
    'Use the link below to continue in Foody.',
    'להמשך ב־Foody יש להשתמש בקישור הבא.',
  ],
  hello: ['Bonjour,', 'Hello,', 'שלום,'],
  platform: ['Compte Foody', 'Foody account', 'חשבון Foody'],
  undo: ['Annuler', 'Undo', 'ביטול פעולה'],
  redo: ['Rétablir', 'Redo', 'ביצוע חוזר'],
  verifyHint: [
    'La boîte reste inchangée jusqu’à la validation du code envoyé à cette adresse.',
    'The current sender stays active until you verify the code sent to this address.',
    'השולח הנוכחי נשאר פעיל עד לאימות הקוד שנשלח לכתובת זו.',
  ],
};
/** The API authorizes each operation. Filter the two collections together
 * to keep stale designs or an old combined response out of the wrong UI. */
export function workspaceData(data: Settings, workspace: 'foody' | 'restaurant'): Settings {
  const triggers = data.triggers.filter((t) => t.restaurant === (workspace === 'restaurant'));
  const kinds = new Set(triggers.map((t) => t.kind));
  return { ...data, triggers, designs: data.designs.filter((d) => kinds.has(d.kind)) };
}
// Mirrors Studio.preview on /test. The recipient is always the signed-in user.
export function testSender(data: Settings, event: Trigger) {
  return event.restaurant && !['staff', 'customer_signup', 'customer_recovery'].includes(event.kind)
    ? data.sender?.address
    : undefined;
}

export function searchText(text: string) {
  return text
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/_/g, ' ');
}

export function permitsButton(event: Trigger) {
  return event.manual || (event.restaurant && event.required !== 'action' && event.required !== 'code');
}
export function groupTriggers(triggers: Trigger[]): [string, Trigger[]][] {
  const groups = new Map<string, Trigger[]>();
  for (const t of triggers) {
    let key: string;
    if (t.manual) key = 'reusable';
    else if (t.restaurant && ['customer_signup', 'customer_recovery'].includes(t.kind))
      key = 'customerAccounts';
    else if (t.restaurant) key = ['staff', 'mailbox'].includes(t.kind) ? 'restaurantTeam' : 'operations';
    else if (t.kind.startsWith('billing')) key = 'plans';
    else if (['owner', 'access', 'branch_manager'].includes(t.kind)) key = 'onboarding';
    else if (t.kind === 'contact') key = 'sales';
    else key = 'identity';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)?.push(t);
  }
  return Array.from(groups);
}
/** Resolve labels without coupling either application to the other portal. */
export function label(locale: Language, key: string) {
  return copy[key]?.[languages.indexOf(locale)] ?? key;
}
/** Build a new draft without embedding personal data or account credentials. */
export function newDraft(event: Pick<Trigger, 'kind' | 'required' | 'restaurant'>, locale: Language): Draft {
  const { kind, required: main, restaurant } = event;
  const mailText = (k: string) => label(locale, k);

  const introductions: Record<string, string> = {
    order: 'intro',
    contact: 'leadText',
    mailbox: 'mailboxText',
    staff: 'invitation',
    branch_manager: 'invitation',
    customer_signup: 'customerSignupText',
    customer_recovery: 'customerRecoveryText',
  };
  const generic = main === 'code' ? 'security' : main === 'action' ? 'securityLink' : 'hello';
  const customerMessage =
    kind === 'customer_signup' ? 'customerSignup' : kind === 'customer_recovery' ? 'customerRecovery' : '';
  const heading = customerMessage ? customerMessage + 'Heading' : kind === 'order' ? 'welcome' : kind;
  const subject = customerMessage ? customerMessage + 'Subject' : kind === 'order' ? 'orderSubject' : kind;
  const blocks: Block[] = [
    { type: 'title', text: mailText(heading), size: 32, bold: true },
    { type: 'text', text: mailText(introductions[kind] ?? generic), size: 16 },
  ];
  if (kind === 'contact') blocks.push({ type: 'text', text: mailText('leadDetails') });
  if (main && main !== 'unsubscribe') blocks.push({ type: main });
  blocks.push({
    type: 'signature',
    text: kind === 'mailbox' ? '{{nom_expediteur}}' : restaurant ? '{{restaurant}}' : 'Foody',
    size: 15,
  });
  if (main === 'unsubscribe') blocks.push({ type: main });
  return {
    id: 0,
    kind,
    locale,
    revision: 0,
    published: 0,
    active: false,
    name: mailText(kind),
    document: {
      subject: mailText(subject),
      preview: '',
      font: 'Arial',
      accent: restaurant ? '#154e40' : '#171717',
      color: '#252728',
      background: '#ffffff',
      radius: 10,
      blocks,
    },
  };
}

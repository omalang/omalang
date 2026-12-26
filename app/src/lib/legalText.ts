import { OMALANG_SAMPLE_BUILD } from "./product";

/**
 * LegalPage shows the operator and contact from legal.ts. Each paragraph that depends on the account
 * service has two texts, chosen by accountsAvailable, and the paragraphs that
 * only apply with accounts are left out without them. The accounts text only
 * ever renders on a hosted website. The text without accounts also covers the
 * desktop app (its export removes the account settings) and a website built
 * without an account key, which may still play audio clips: the hosting and
 * audio sentences (the L1 draft's r2) say which delivery each part is for.
 */
export interface LegalSection {
  readonly heading: string;
  readonly paragraphs: readonly string[];
}

export interface LegalDocument {
  readonly title: string;
  readonly lead: string;
  readonly sections: readonly LegalSection[];
}

/** `codeEntry`: the private alpha, where Cloudflare's code by mail opens the account and there is no password. */
export function privacyNotice(
  appName: string,
  { accountsAvailable, codeEntry = false }: { accountsAvailable: boolean; codeEntry?: boolean },
): LegalDocument {
  if (OMALANG_SAMPLE_BUILD) return samplePrivacyNotice(appName);
  const withAccounts = (paragraphs: readonly string[]): readonly string[] => (accountsAvailable ? paragraphs : []);
  return {
    title: "Privacy notice",
    lead: `This notice says what ${appName} keeps and sends while you use it. ${appName} is in alpha: a test version.`,
    sections: [
      {
        heading: "Without an account",
        paragraphs: [
          "You can use the app without an account. Your progress and your settings then stay in this browser on this device, and so do the course files you download.",
          accountsAvailable
            ? "While you are not signed in, the app does not send your progress, answers or reports anywhere."
            : "The app does not send your progress, answers or reports anywhere.",
        ],
      },
      {
        heading: "What the app connects to",
        paragraphs: [
          accountsAvailable
            ? "On this website, the app loads its pages, course files and sentences from our hosting provider: Cloudflare, or Vercel for the earlier alpha site."
            : "On the website, the app loads its pages, course files and sentences from our hosting provider: Cloudflare, or Vercel for the earlier alpha site. The desktop app loads them from the files installed with it, so opening a lesson there sends nothing to a hosting provider.",
          accountsAvailable
            ? "It also connects to our account service, Supabase, to sign you in and to sync your progress. If this copy plays audio clips, it loads them from Supabase's file storage, also when you are not signed in. Those requests carry no account details, but they show the course language and can show which lesson or clip they are for. Even when you are not signed in, the app reads card wording corrections from Supabase; those requests carry no account details."
            : "This copy of the app has no account service. If it plays audio clips, it loads them from Supabase's file storage, with no account details; those requests show the course language and can show which lesson or clip they are for. Apart from that, the website connects only to the site it was loaded from. The desktop app has no audio clips and loads nothing from outside the files installed with it.",
          accountsAvailable
            ? "When you use this website, these services see your IP address and the usual details of each request, and may keep them in their logs."
            : "On the website, our hosting provider sees your IP address and the usual details of each request, and so does Supabase for audio clips. They may keep them in their logs. Opening pages and lessons in the desktop app sends them nothing.",
          "Fonts are served from this site. The app contains no advertising or analytics code, and we have not turned on visitor statistics at our hosting provider.",
        ],
      },
      {
        heading: "What the app records while you learn",
        paragraphs: [
          "While you learn, the app records each answer: what was asked, whether you got it right, which wrong choice you picked, whether you used a hint, how many tries it took and how long you took to answer.",
          accountsAvailable
            ? "These records stay in this browser. When you are signed in, they sync to your account with the rest of your progress."
            : "These records stay in this browser.",
          accountsAvailable
            ? "Apart from these records, which go only to your own account, the app sends no crash reports and no usage statistics. To tell us about a problem, use Report a problem."
            : "The app sends no crash reports and no usage statistics.",
        ],
      },
      {
        heading: "If you create an account",
        paragraphs: [
          accountsAvailable && codeEntry
            ? "To open an account you give your email address. Cloudflare sends a code to it, checks the code and tells the app your address. The account service keeps your address."
            : accountsAvailable
            ? "To create an account you give an email address, a username and a password. The account service keeps your email address, and your username is kept in your profile there."
            : "This copy of the app has no accounts, so you cannot create one here.",
          ...withAccounts(codeEntry ? [] : [
            "The app sends your password only to the account service, which checks it when you sign in.",
            "If your account needs a confirmed email address, the sign-up screen says so and the account service sends you a confirmation email.",
            "If you ask to reset your password, the app asks the account service to send you a reset email. Whether and when it arrives depends on the account service's mail setup.",
          ]),
          ...withAccounts([
            "Supabase stores your account data in its EU region.",
          ]),
        ],
      },
      {
        heading: "What syncs to your account",
        paragraphs: [
          accountsAvailable
            ? "When you are signed in, the app copies its learning records to your account, so you can go on from another device: your reviews, your answers in lessons and practice, words you mark as known, your reports and the other records of what you do in the course."
            : "This copy of the app has no accounts, so nothing syncs. Everything the app records stays on this device.",
          "Each record carries the time it was made and an id the app made for this device.",
          ...withAccounts([
            "When you confirm a Reader import while signed in, the app saves a private copy to your account and keeps a copy on this device. If the upload fails, the device copy waits for another attempt. Older device-only texts stay in this browser and are never uploaded automatically. Reader texts are separate from the progress export.",
            "Sync runs only while the app is open, for example when you open it, when you come back to its tab or back online, when a lesson ends and when you send a report.",
            "If you used the app on this device before you signed in, it asks whether to move that progress to your account. It moves only if you say yes.",
          ]),
          "There are no backups during the alpha. The alpha may lose your progress, on this device or in your account.",
        ],
      },
      {
        heading: "Reports and feedback",
        paragraphs: [
          accountsAvailable
            ? "If the report sheet asks you to sign in, it saves and sends nothing while you are signed out. When you are signed in, a new report is saved on this device first and goes to your account with your progress sync. What is sent holds your note, the reasons you pick, the card, sentence or grammar item it is about, and the app's build, look and screen. The copy that is sent never holds your browser details, your screen size or the page address. Reports saved by older versions of the app may still hold those on this device."
            : "With no account service, you can still use Report a problem. Your report, including any note you enter, is saved only on this device. The app does not send that report.",
          accountsAvailable
            ? "A report that reaches your account is stored in our database with your account data. It is linked to your account, so we can see who sent it. Other users cannot read it. The people who run the app can, and we read it to fix problems. Without an account, Report a problem sends nothing; you can tell us in the testers' group chat instead."
            : "A saved report stays on this device until you clear the data on this device in Settings. You can also tell us about a problem in the testers' group chat.",
          "If Settings shows Send feedback, it opens your own mail app with a message to the feedback address. The message starts with the app's build, your course language, look and screen. You can delete those lines before you send it.",
        ],
      },
      {
        heading: "Cookies and storage in your browser",
        paragraphs: [
          accountsAvailable
            ? "When you sign in, the account service keeps your sign-in in cookies on this site whose names start with sb-. They keep you signed in. The app sets no other cookies. Our hosting provider may set its own."
            : "The app sets no cookies. Our hosting provider may set its own.",
          "The app also keeps data in your browser's local storage, IndexedDB and cache storage: your settings, your progress records, downloaded course files and the files that let the app work offline. A service worker serves those files when you are offline.",
          "Your progress and settings stay in this browser until you clear them or the browser does. Some browsers clear site data, for example when the device runs low on space. Settings has a button that asks the browser to keep it.",
          "Downloaded course files and audio can be removed by the app or the browser to free space. The app downloads them again when it needs them.",
          accountsAvailable
            ? "Records synced to your account stay in our database until you delete your account. Deleting it removes your account, your profile and the records synced to it. The app may keep a note that the deletion took place, with your account id and its time, so it can confirm it."
            : "Nothing the app records is kept outside this device.",
          "Settings has actions that clear the data on this device.",
        ],
      },
      {
        heading: "Speech",
        paragraphs: [
          "The speak button uses your browser's built-in speech. Some browsers send the text to an online voice service.",
        ],
      },
      {
        heading: "Your choices",
        paragraphs: [
          accountsAvailable
            ? "When you are signed in, Settings lets you export your account data as a file (Export my data), delete your account (Delete account) and sign out. If your browser does not offer Delete account, write to the contact address above."
            : "This copy of the app has no accounts. Settings has actions that clear the data on this device.",
        ],
      },
      {
        heading: "How long data is kept",
        paragraphs: [
          accountsAvailable
            ? "Data on this device stays until you clear it or the browser does. Your account and the records synced to it stay in our database until you delete your account. There are no backup copies to keep longer."
            : "Data on this device stays until you clear it or the browser does. The app keeps nothing anywhere else.",
        ],
      },
      {
        heading: "Your rights",
        paragraphs: [
          accountsAvailable
            ? "You can take a copy of your account data with Export my data, and remove it with Delete account, both in Settings. You can also write to the contact address above to ask what we hold about you, to have it corrected or to have it deleted."
            : "Everything the app keeps is on this device, and Settings can clear it. For any question, write to the contact address above.",
        ],
      },
      {
        heading: "Changes to this notice",
        paragraphs: [
          "We may change this notice while the alpha runs. The current version is always on this page. We tell testers in the testers' group chat when the app changes what it keeps or sends.",
        ],
      },
    ],
  };
}

export function termsOfUse(
  appName: string,
  { signUpOpen, codeEntry = false }: { signUpOpen: boolean; codeEntry?: boolean },
): LegalDocument {
  if (OMALANG_SAMPLE_BUILD) return sampleTermsOfUse(appName);
  return {
    title: "Terms of use",
    lead: `These terms cover your use of ${appName} while it is in alpha.`,
    sections: [
      {
        heading: "What it is",
        paragraphs: [
          `${appName} is a language course in alpha: a test version. It has no payments.`,
          signUpOpen
            ? "Anyone with the link can create an account. The site asks search engines not to list it."
            : "The site asks search engines not to list it.",
          "There are no backups during the alpha. The alpha may lose your progress, on this device or in your account.",
        ],
      },
      {
        heading: "Your account",
        paragraphs: [
          codeEntry
            ? "Keep your login codes to yourself. One account is for one person."
            : "If you have an account, keep your password to yourself and use an email address you can read, so a reset email reaches you. One account is for one person.",
        ],
      },
      {
        heading: "Course content",
        paragraphs: [
          "The course is built on open language data and software, each under its own licence. Sources and credits lists them.",
        ],
      },
      {
        heading: "Using the app",
        paragraphs: [
          "Use the app to learn. Do not try to break it, overload it or reach other people's data. Do not put other people's personal details in a report.",
        ],
      },
      {
        heading: "No guarantee",
        paragraphs: [
          "This is a test version. The course may have mistakes, and the app may change, stop working for a while or end. We do not promise that it works well or all the time.",
        ],
      },
      {
        heading: "Ending your use",
        paragraphs: [
          "If you have an account, you can delete it in Settings, or ask us to delete it at the contact address above.",
          "You can stop using the app at any time. We may close an account that breaks these terms, and we may end the alpha. We tell testers in the testers' group chat before the alpha ends.",
        ],
      },
      {
        heading: "Changes to these terms",
        paragraphs: ["We may change these terms while the alpha runs. The current version is always on this page."],
      },
    ],
  };
}

function samplePrivacyNotice(appName: string): LegalDocument {
  return {
    title: "Privacy notice",
    lead: `This notice says what ${appName} keeps and sends while you use it. This is a sample version.`,
    sections: [
      {
        heading: "Without an account",
        paragraphs: [
          "You can use the app without an account. Your progress and your settings then stay in this browser on this device, and so do the course files you download.",
          "The app does not send your progress, answers or reports anywhere.",
        ],
      },
      {
        heading: "What the app connects to",
        paragraphs: [
          "The app loads its pages and the sample lesson from wherever this copy is hosted.",
          "This copy of the app has no account service. Apart from speech, the app connects only to the site it was loaded from.",
          "Wherever this copy is hosted, the host sees your IP address and the usual details of each request, and may keep them in its logs.",
          "Fonts are served from this site. The app contains no advertising or analytics code and turns on no visitor statistics.",
        ],
      },
      {
        heading: "What the app records while you learn",
        paragraphs: [
          "While you learn, the app records each answer: what was asked, whether you got it right, which wrong choice you picked, whether you used a hint, how many tries it took and how long you took to answer.",
          "These records stay in this browser.",
          "The app sends no crash reports and no usage statistics.",
        ],
      },
      {
        heading: "If you create an account",
        paragraphs: [
          "This copy of the app has no accounts, so you cannot create one here.",
        ],
      },
      {
        heading: "What syncs to your account",
        paragraphs: [
          "This copy of the app has no accounts, so nothing syncs. Everything the app records stays on this device.",
          "Each record carries the time it was made and an id the app made for this device.",
          "There are no backups in this sample. The sample may lose your progress on this device.",
        ],
      },
      {
        heading: "Reports and feedback",
        paragraphs: [
          "With no account service, you can still use Report a problem. Your report, including any note you enter, is saved only on this device. The app does not send that report.",
          "A saved report stays on this device until you clear the data on this device in Settings.",
          "If Settings shows Send feedback, it opens your own mail app with a message to the feedback address. The message starts with the app's build, your course language, look and screen. You can delete those lines before you send it.",
        ],
      },
      {
        heading: "Cookies and storage in your browser",
        paragraphs: [
          "The app sets no cookies. Wherever this copy is hosted, the host may set its own.",
          "The app also keeps data in your browser's local storage, IndexedDB and cache storage: your settings, your progress records, downloaded course files and the files that let the app work offline. A service worker serves those files when you are offline.",
          "Your progress and settings stay in this browser until you clear them or the browser does. Some browsers clear site data, for example when the device runs low on space. Settings has a button that asks the browser to keep it.",
          "Downloaded course files can be removed by the app or the browser to free space. The app downloads them again when it needs them.",
          "Nothing the app records is kept outside this device.",
          "Settings has actions that clear the data on this device.",
        ],
      },
      {
        heading: "Speech",
        paragraphs: [
          "The speak button uses your browser's built-in speech. Some browsers send the text to an online voice service.",
        ],
      },
      {
        heading: "Your choices",
        paragraphs: [
          "This copy of the app has no accounts. Settings has actions that clear the data on this device.",
        ],
      },
      {
        heading: "How long data is kept",
        paragraphs: [
          "Data on this device stays until you clear it or the browser does. The app keeps nothing anywhere else.",
        ],
      },
      {
        heading: "Your rights",
        paragraphs: [
          "Everything the app keeps is on this device, and Settings can clear it. For any question, write to the contact address above.",
        ],
      },
      {
        heading: "Changes to this notice",
        paragraphs: [
          "We may change this notice. The current version is always on this page.",
        ],
      },
    ],
  };
}

function sampleTermsOfUse(appName: string): LegalDocument {
  return {
    title: "Terms of use",
    lead: `These terms cover your use of ${appName}. This is a sample version.`,
    sections: [
      {
        heading: "What it is",
        paragraphs: [
          `${appName} is a language course. This is a sample version. It has no payments.`,
          "The site asks search engines not to list it.",
          "There are no backups in this sample. The sample may lose your progress on this device.",
        ],
      },
      {
        heading: "Your account",
        paragraphs: ["This sample has no accounts."],
      },
      {
        heading: "Course content",
        paragraphs: [
          "The sample lesson and the software it uses are under their own licences. Sources and credits lists them.",
        ],
      },
      {
        heading: "Using the app",
        paragraphs: [
          "Use the app to learn. Do not try to break it, overload it or reach other people's data. Do not put other people's personal details in a report.",
        ],
      },
      {
        heading: "No guarantee",
        paragraphs: [
          "This is a sample version. The sample may have mistakes, and the app may change, stop working for a while or end. We do not promise that it works well or all the time.",
        ],
      },
      {
        heading: "Ending your use",
        paragraphs: [
          "You can stop using the app at any time. We may change or end this sample.",
        ],
      },
      {
        heading: "Changes to these terms",
        paragraphs: ["We may change these terms. The current version is always on this page."],
      },
    ],
  };
}

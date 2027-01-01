import profileData from "./profile.json";

export type ProjectStatus = "Public" | "Public preview" | "Private case study" | "Private prototype" | "Archived public";
export type ProjectVisual = "portfolio" | "cadence" | "spools" | "charity" | "nfc" | "civic" | "campaign" | "screenshot";
export type ProjectIcon = "blocks" | "radio" | "database" | "cpu" | "map" | "globe" | "layers";
export type UtilityStatus = "Available" | "Preview";
export type UtilityIcon = "map-pinned" | "swords" | "book-open" | "trees" | "inbox" | "hard-drive";

export type Profile = {
  name: string;
  title: string;
  employer: string;
  location: string;
  email: string;
  github: string;
  linkedin: string;
  resume: string;
  tagline: string;
  intro: string;
  seoDescription: string;
};

export type PageMetadata = {
  lastModified: string;
};

export type Highlight = {
  value: string;
  label: string;
  description: string;
};

export type Skill = {
  title: string;
  summary: string;
  items: string[];
};

export type Experience = {
  role: string;
  organization: string;
  dates: string;
  location: string;
  employmentType?: string;
  summary: string;
  bullets: string[];
  progression?: string;
};

export type CaseStudySection = {
  title: string;
  points: string[];
};

export type Project = {
  slug: string;
  title: string;
  searchTitle: string;
  question: string;
  answer: string;
  label: string;
  summary: string;
  role: string;
  details: string[];
  cardHighlights: string[];
  caseStudySections: CaseStudySection[];
  stack: string[];
  status: ProjectStatus;
  visual: ProjectVisual;
  icon: ProjectIcon;
  href?: string;
  source?: string;
  screenshot?: {
    path: string;
    alt: string;
    width: number;
    height: number;
  };
  lastModified: string;
};

export type Utility = {
  slug: string;
  title: string;
  label: string;
  summary: string;
  capabilities: string[];
  stack: string[];
  status: UtilityStatus;
  icon: UtilityIcon;
  desktop?: {
    operatingSystems: string[];
    repository: string;
    screenshot: string;
  };
  lastModified: string;
};

export type SiteNavItem = {
  href: string;
  label: string;
};

export type ProfileData = {
  profile: Profile;
  pageMetadata: Record<string, PageMetadata>;
  highlights: Highlight[];
  skills: Skill[];
  experience: Experience[];
  utilities: Utility[];
  projects: Project[];
  siteNav: SiteNavItem[];
};

export const data = profileData as ProfileData;
export const { profile, pageMetadata, highlights, skills, experience, utilities, projects, siteNav } = data;

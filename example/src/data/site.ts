export interface NavItem {
  label: string;
  href: string;
  children?: { label: string; href: string; description?: string }[];
}

export const SITE = {
  name: 'Starter Site',
  tagline: 'A minimal, editable Astro site powered by Halley.',
  description:
    'A minimal Astro starter site ready for live inline editing, AI-assisted updates, static search, and one-click publishing with Halley.',
  email: 'hello@example.com',
  phone: '555.019.2834',
  phoneHref: 'tel:+15550192834',
  address: {
    street: '100 Main Street',
    cityStateZip: 'Portland, OR 97205',
    full: '100 Main Street, Portland, OR 97205',
  },
  hours: 'Mon–Fri, 9:00 AM – 5:00 PM',
} as const;

export const NAV_ITEMS: NavItem[] = [
  {
    label: 'About',
    href: '/about',
    children: [
      { label: 'Our Story', href: '/about', description: 'Who we are and what guides our work' },
      { label: 'Contact & Hours', href: '/contact', description: 'Location, hours, and ways to reach us' },
    ],
  },
  {
    label: 'Updates',
    href: '/updates',
  },
  {
    label: 'Contact',
    href: '/contact',
  },
];

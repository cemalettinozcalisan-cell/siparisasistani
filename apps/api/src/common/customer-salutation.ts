export type CustomerGender = 'male' | 'female' | null;

const MALE_NAMES = new Set([
  'adnan', 'ahmet', 'ali', 'alper', 'arda', 'atakan', 'ayhan', 'baran', 'baris',
  'burak', 'cem', 'cemal', 'cenk', 'emre', 'enes', 'eray',
  'erdem', 'eren', 'ersin', 'fatih', 'ferit', 'furkan', 'hakan', 'halil',
  'hasan', 'huseyin', 'ibrahim', 'ismail', 'kerem', 'levent', 'mehmet',
  'mert', 'murat', 'mustafa', 'oguz', 'onur', 'osman', 'ozan',
  'serkan', 'sinan', 'suleyman', 'tarik', 'tolga', 'volkan',
  'yasin', 'yavuz', 'yigit', 'yusuf', 'zafer',
]);

const FEMALE_NAMES = new Set([
  'aylin', 'ayse', 'asli', 'burcu', 'cansu', 'ceyda', 'damla', 'defne',
  'dilek', 'doga', 'duygu', 'ece', 'eda', 'elif', 'elvan', 'emine',
  'esra', 'ezgi', 'fatma', 'filiz', 'gamze', 'gizem', 'gozde', 'gul',
  'hatice', 'hulya', 'ipek', 'irem', 'kubra', 'leyla', 'merve', 'melis',
  'mine', 'nazli', 'neslihan', 'nihal', 'nilay', 'ozge', 'pelin', 'pinar',
  'selin', 'sema', 'serpil', 'sevgi', 'seyma', 'sibel', 'simge', 'sude',
  'tugba', 'yasemin', 'zeliha', 'zeynep',
]);

// Türkçede unisex kullanılan isimlerde cinsiyet tahmini yapılmaz; sadece nötr hitap kullanılır.
const UNISEX_NAMES = new Set([
  'bilge', 'deniz', 'ugur', 'yuksel', 'derya', 'ozgur', 'umut', 'yagmur',
  'evren', 'aydin', 'can', 'ilkay',
]);

function foldName(value: string): string {
  return value
    .toLocaleLowerCase('tr-TR')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ı/g, 'i');
}

export function inferCustomerGender(firstName: string): CustomerGender {
  const key = foldName(firstName.trim());
  if (!key) return null;
  if (UNISEX_NAMES.has(key)) return null;
  if (FEMALE_NAMES.has(key)) return 'female';
  if (MALE_NAMES.has(key)) return 'male';
  return null;
}

/**
 * Doğum günü/veda gibi mesajlarda kullanılan hitap.
 * Tam ad yerine yalnızca ilk ad + cinsiyet unvanı kullanılır.
 * Cinsiyet bilinmiyorsa sadece "Efendim" döner.
 */
export function customerSalutation(name?: string, gender?: CustomerGender): string {
  const clean = String(name ?? '').trim();
  if (!clean) return 'Efendim';
  const firstName = clean.split(/\s+/)[0];
  const resolved = gender ?? inferCustomerGender(firstName);
  if (resolved === 'male') return `Efendim ${firstName} Bey`;
  if (resolved === 'female') return `Efendim ${firstName} Hanım`;
  return 'Efendim';
}

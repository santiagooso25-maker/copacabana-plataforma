// Source: ADUNI, Primer Simulacro de Examen de Admisión UNMSM,
// Ciclo Intensivo San Marcos II, Lima 2020, cover and printed pp. 5–12.
export const ADUNI_MODEL_ID = 'aduni-sm2-2020';
export const ADUNI_AREAS = ['Ciencias de la Salud','Ciencias Básicas','Ingeniería','Ciencias Económicas y de la Gestión','Humanidades y Ciencias Jurídicas y Sociales'];
// The five columns correspond to areas A–E. Empty means no questions assigned.
export const ADUNI_SUBJECTS = [
 ['Habilidad verbal','1-15','1-15','1-15','1-15','1-15'],
 ['Habilidad lógico-matemática','16-30','16-30','16-30','16-30','16-30'],
 ['Aritmética','31-33','31-34','31-34','31-34','31-32'],
 ['Geometría','35-37','35-38','35-38','35-37','35-36'],
 ['Álgebra','39-40','39-42','39-42','39-41','39-40'],
 ['Trigonometría','43-44','43-45','43-45','43-44',''],
 ['Lenguaje','46-52','46-51','46-52','46-53','46-53'],
 ['Literatura','54-57','54-57','54-57','54-57','54-59'],
 ['Psicología','60-65','60-63','60-63','60-65','60-65'],
 ['Educación Cívica','66-69','66-69','66-69','66-69','66-69'],
 ['Historia del Perú y Universal','70-72, 75-76','70-71, 75-76','70-72, 75-76','70-72, 75-77','70-79'],
 ['Geografía','80-83','80-83','80-83','80-83','80-84'],
 ['Economía','85-88','85-88','85-88','85-94','85-89'],
 ['Filosofía','95-98','95-98','95-98','95-98','95-102'],
 ['Física','103-107','103-109','103-109','103-106','103-106'],
 ['Química','110-116','110-116','110-115','110-113','110-113'],
 ['Biología','117-126','117-123','117-122','117-120','117-120']
];
export function aduniAreas(){return ADUNI_AREAS.map((name,i)=>({id:'ABCDE'[i],name,range:ADUNI_SUBJECTS.map(row=>row[i+1]).filter(Boolean).join(', '),inherit:true,correct:'',incorrect:'',blank:'',duration:''}));}
export const ADUNI_DEFAULTS = Object.freeze({correct:'20',incorrect:'-1.125',blank:'0',areasEnabled:true,expectedQuestions:126,optionCount:4});

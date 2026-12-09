/**
 * Indian Railways zone / division / unit → state, for IREPS tenders from all of India.
 * Matching is by the division or unit name as IREPS prints it (e.g. "SCR / Secunderabad Division").
 */

interface Place {
  re: RegExp;
  state: string;
  zone: string;
  division: string;
  district: string;
}

const P = (re: RegExp, zone: string, division: string, state: string, district = division): Place => ({ re, zone, division, state, district });

// More specific names first (e.g. "Mumbai Central" before "Mumbai")
const PLACES: Place[] = [
  // South Central / South Coast
  P(/secunderabad/i, 'SCR', 'Secunderabad', 'Telangana', 'Hyderabad'),
  P(/hyderabad|\bhyb\b/i, 'SCR', 'Hyderabad', 'Telangana'),
  P(/kazipet|\bkzj\b/i, 'SCR', 'Kazipet', 'Telangana', 'Hanumakonda'),
  P(/nanded|\bned\b/i, 'SCR', 'Nanded', 'Maharashtra'),
  P(/vijayawada|\bbza\b/i, 'SCoR', 'Vijayawada', 'Andhra Pradesh', 'NTR'),
  P(/guntur|\bgnt\b/i, 'SCoR', 'Guntur', 'Andhra Pradesh'),
  P(/guntakal|\bgtl\b/i, 'SCoR', 'Guntakal', 'Andhra Pradesh', 'Anantapur'),
  P(/waltair|visakhapatnam|vizag|\bwat\b|south coast/i, 'SCoR', 'Visakhapatnam', 'Andhra Pradesh', 'Visakhapatnam'),
  // East Coast
  P(/khurda|\bkur\b|bhubaneswar/i, 'ECoR', 'Khurda Road', 'Odisha', 'Khordha'),
  P(/sambalpur|\bsbp\b/i, 'ECoR', 'Sambalpur', 'Odisha'),
  P(/rayagada/i, 'ECoR', 'Rayagada', 'Odisha'),
  // Southern
  P(/chennai|\bmas\b|perambur|\bicf\b|integral coach/i, 'SR', 'Chennai', 'Tamil Nadu'),
  P(/madurai|\bmdu\b/i, 'SR', 'Madurai', 'Tamil Nadu'),
  P(/tiruchchirappalli|tiruchirappalli|trichy|\btpj\b/i, 'SR', 'Tiruchchirappalli', 'Tamil Nadu'),
  P(/salem/i, 'SR', 'Salem', 'Tamil Nadu'),
  P(/palakkad|palghat|\bpgt\b/i, 'SR', 'Palakkad', 'Kerala'),
  P(/thiruvananthapuram|trivandrum|\btvc\b/i, 'SR', 'Thiruvananthapuram', 'Kerala'),
  // South Western
  P(/hubballi|hubli|\bubl\b/i, 'SWR', 'Hubballi', 'Karnataka', 'Dharwad'),
  P(/bengaluru|bangalore|\bsbc\b|rail wheel factory|\brwf\b/i, 'SWR', 'Bengaluru', 'Karnataka'),
  P(/mysuru|mysore|\bmys\b/i, 'SWR', 'Mysuru', 'Karnataka'),
  // Central / Konkan
  P(/bhusawal|\bbsl\b/i, 'CR', 'Bhusawal', 'Maharashtra', 'Jalgaon'),
  P(/pune/i, 'CR', 'Pune', 'Maharashtra'),
  P(/solapur|\bsur\b/i, 'CR', 'Solapur', 'Maharashtra'),
  P(/konkan|\bkrcl\b|ratnagiri|karwar/i, 'KR', 'Konkan Railway', 'Maharashtra', 'Ratnagiri'),
  P(/mumbai central|\bbct\b/i, 'WR', 'Mumbai Central', 'Maharashtra', 'Mumbai'),
  P(/mumbai|\bcsmt\b|\bcstm\b/i, 'CR', 'Mumbai', 'Maharashtra'),
  P(/nagpur|\bngp\b/i, 'CR', 'Nagpur', 'Maharashtra'),
  // South East Central
  P(/bilaspur|\bbsp\b/i, 'SECR', 'Bilaspur', 'Chhattisgarh'),
  P(/raipur/i, 'SECR', 'Raipur', 'Chhattisgarh'),
  // Western / West Central
  P(/vadodara|baroda|\bbrc\b/i, 'WR', 'Vadodara', 'Gujarat'),
  P(/ahmedabad|\badi\b/i, 'WR', 'Ahmedabad', 'Gujarat'),
  P(/rajkot|\brjt\b/i, 'WR', 'Rajkot', 'Gujarat'),
  P(/bhavnagar|\bbvp\b/i, 'WR', 'Bhavnagar', 'Gujarat'),
  P(/ratlam|\brtm\b/i, 'WR', 'Ratlam', 'Madhya Pradesh'),
  P(/jabalpur|\bjbp\b/i, 'WCR', 'Jabalpur', 'Madhya Pradesh'),
  P(/bhopal|\bbpl\b/i, 'WCR', 'Bhopal', 'Madhya Pradesh'),
  P(/kota/i, 'WCR', 'Kota', 'Rajasthan'),
  // North Western
  P(/jaipur/i, 'NWR', 'Jaipur', 'Rajasthan'),
  P(/ajmer|\baii\b/i, 'NWR', 'Ajmer', 'Rajasthan'),
  P(/bikaner|\bbkn\b/i, 'NWR', 'Bikaner', 'Rajasthan'),
  P(/jodhpur/i, 'NWR', 'Jodhpur', 'Rajasthan'),
  // Northern / North Central / North Eastern
  P(/delhi|\bdli\b|\bndls\b/i, 'NR', 'Delhi', 'Delhi'),
  P(/ambala|\bumb\b/i, 'NR', 'Ambala', 'Haryana'),
  P(/firozpur|ferozpur|\bfzr\b/i, 'NR', 'Firozpur', 'Punjab'),
  P(/kapurthala|\brcf\b|rail coach factory/i, 'PU', 'RCF Kapurthala', 'Punjab'),
  P(/patiala|\bdmw\b|\bplw\b/i, 'PU', 'Patiala Locomotive Works', 'Punjab'),
  P(/moradabad/i, 'NR', 'Moradabad', 'Uttar Pradesh'),
  P(/lucknow|\blko\b|\bljn\b|rdso/i, 'NR', 'Lucknow', 'Uttar Pradesh'),
  P(/prayagraj|allahabad|\bald\b|\bpryj\b/i, 'NCR', 'Prayagraj', 'Uttar Pradesh'),
  P(/agra|\bagc\b/i, 'NCR', 'Agra', 'Uttar Pradesh'),
  P(/jhansi|\bjhs\b/i, 'NCR', 'Jhansi', 'Uttar Pradesh'),
  P(/izzatnagar|\bizn\b|bareilly/i, 'NER', 'Izzatnagar', 'Uttar Pradesh', 'Bareilly'),
  P(/varanasi|\bbsb\b|banaras locomotive|\bblw\b|\bdlw\b/i, 'NER', 'Varanasi', 'Uttar Pradesh'),
  P(/gorakhpur|\bgkp\b/i, 'NER', 'Gorakhpur', 'Uttar Pradesh'),
  P(/raebareli|rae bareli|\bmcf\b|modern coach/i, 'PU', 'MCF Raebareli', 'Uttar Pradesh'),
  P(/mughalsarai|\bddu\b|deen dayal/i, 'ECR', 'Pt. DDU', 'Uttar Pradesh', 'Chandauli'),
  // East Central / Eastern / South Eastern / North East Frontier
  P(/danapur|\bdnr\b|patna/i, 'ECR', 'Danapur', 'Bihar', 'Patna'),
  P(/samastipur|\bspj\b/i, 'ECR', 'Samastipur', 'Bihar'),
  P(/sonpur|\bsee\b/i, 'ECR', 'Sonpur', 'Bihar', 'Saran'),
  P(/bela|\brwp\b|rail wheel plant/i, 'PU', 'Rail Wheel Plant Bela', 'Bihar', 'Saran'),
  P(/dhanbad|\bdhn\b/i, 'ECR', 'Dhanbad', 'Jharkhand'),
  P(/chakradharpur|\bckp\b/i, 'SER', 'Chakradharpur', 'Jharkhand', 'West Singhbhum'),
  P(/ranchi|\brnc\b/i, 'SER', 'Ranchi', 'Jharkhand'),
  P(/howrah|\bhwh\b/i, 'ER', 'Howrah', 'West Bengal'),
  P(/sealdah|\bsdah\b/i, 'ER', 'Sealdah', 'West Bengal', 'Kolkata'),
  P(/metro railway|kolkata metro/i, 'MR', 'Metro Railway', 'West Bengal', 'Kolkata'),
  P(/asansol|\basn\b|chittaranjan|\bclw\b/i, 'ER', 'Asansol', 'West Bengal', 'Paschim Bardhaman'),
  P(/malda|\bmldt\b/i, 'ER', 'Malda', 'West Bengal'),
  P(/kharagpur|\bkgp\b/i, 'SER', 'Kharagpur', 'West Bengal', 'Paschim Medinipur'),
  P(/adra/i, 'SER', 'Adra', 'West Bengal', 'Purulia'),
  P(/alipurduar|\bapdj\b/i, 'NFR', 'Alipurduar', 'West Bengal'),
  P(/katihar|\bkir\b/i, 'NFR', 'Katihar', 'Bihar'),
  P(/rangiya|\brny\b/i, 'NFR', 'Rangiya', 'Assam', 'Kamrup'),
  P(/lumding|\blmg\b/i, 'NFR', 'Lumding', 'Assam', 'Hojai'),
  P(/tinsukia|\btsk\b/i, 'NFR', 'Tinsukia', 'Assam'),
  P(/maligaon|guwahati|\bghy\b/i, 'NFR', 'Maligaon (HQ)', 'Assam', 'Kamrup Metropolitan'),
  // Zone headquarters by name (when no division is printed)
  P(/south central/i, 'SCR', 'SCR HQ', 'Telangana', 'Hyderabad'),
  P(/southern railway/i, 'SR', 'SR HQ', 'Tamil Nadu', 'Chennai'),
  P(/south western/i, 'SWR', 'SWR HQ', 'Karnataka', 'Dharwad'),
  P(/central railway/i, 'CR', 'CR HQ', 'Maharashtra', 'Mumbai'),
  P(/western railway/i, 'WR', 'WR HQ', 'Maharashtra', 'Mumbai'),
  P(/northern railway/i, 'NR', 'NR HQ', 'Delhi', 'Delhi'),
  P(/eastern railway/i, 'ER', 'ER HQ', 'West Bengal', 'Kolkata'),
];

export interface IrepsLocation {
  state: string;
  zone: string;
  division: string;
  district: string;
}

/** Best guess of where an IREPS tender is, from its zone / division / department text. */
export function irepsLocation(text: string): IrepsLocation {
  for (const p of PLACES) if (p.re.test(text)) return { state: p.state, zone: p.zone, division: p.division, district: p.district };
  return { state: 'India', zone: 'IR', division: 'Indian Railways', district: 'Not available' };
}

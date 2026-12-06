"""CPNS openings: qualification names, places in unit names, puskesmas locations and hospital matching."""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import casn_match as cm  # noqa: E402

IDX = {"florestimur": [("5306", "ntt")], "k:surabaya": [("3578", "jatim")], "jakartaselatan": [("3174", "jakarta")],
       "pohuwato": [("7504", "gorontalo")], "k:kotamobagu": [("7174", "sulut")], "bogor": [("3201", "jabar")],
       "k:bogor": [("3271", "jabar")]}


def hosp(id_, name, kab_id="1", kab="Kab", prov="Prov", owner="Pemkab"):
    return {"id": id_, "name": name, "kab_id": kab_id, "kab": kab, "prov": prov, "owner": owner, "lat": 0, "lng": 0}


class Qualifications(unittest.TestCase):
    def test_profesi_dokter_is_its_own_key(self):
        self.assertEqual(cm.qualification("PROFESI DOKTER")[0], "dr")
        self.assertEqual(cm.qualification("PROFESI DOKTER GIGI")[0], "drg")

    def test_specialists_use_dashboard_codes(self):
        self.assertEqual(cm.qualification("SPESIALIS NEUROLOGI | SPESIALIS SYARAF")[3], "Sp.N")
        self.assertEqual(cm.qualification("DOKTER SPESIALIS ANAK")[3], "Sp.A")
        self.assertEqual(cm.qualification("SPESIALIS BEDAH ANAK")[3], "Sp.BA")  # not pediatrics
        self.assertEqual(cm.qualification("DOKTER SPESIALIS BEDAH")[3], "Sp.B")
        self.assertEqual(cm.qualification("DOKTER SPESIALIS ORTHOPAEDI DAN TRAUMATOLOGI")[3], "Sp.OT")

    def test_subspecialists_and_dental_specialists_are_separate(self):
        self.assertTrue(cm.qualification("SUBSPESIALIS PENYAKIT DALAM - GINJAL HIPERTENSI")[0].startswith("sub:"))
        self.assertTrue(cm.qualification("PROFESI DOKTER SUB SPESIALIS BEDAH-BEDAH DIGESTIF")[0].startswith("sub:"))
        self.assertTrue(cm.qualification("SPESIALIS BEDAH MULUT DAN MAKSILOFASIAL")[0].startswith("drgsp:"))


class TenagaKesehatan(unittest.TestCase):
    def test_positions_are_keyed_by_jabatan_with_english(self):
        key, label_id, label_en = cm.nakes_position("PERAWAT TERAMPIL")
        self.assertEqual((key, label_id), ("nakes:perawatterampil", "Perawat Terampil"))
        self.assertIn("nurse", label_en)
        self.assertNotEqual(cm.nakes_position("PERAWAT AHLI PERTAMA")[0], key)  # the level matters

    def test_education_levels(self):
        self.assertEqual(cm.education("D-III KEPERAWATAN"), ["D-III"])
        self.assertEqual(cm.education("PROFESI NERS | NERS SPESIALIS KEPERAWATAN ANAK"), ["Profesi Ners"])
        self.assertEqual(cm.education("D-IV GIZI | S-1 GIZI | D-IV GIZI KLINIK"), ["D-IV", "S-1"])


class WorkUnitPaths(unittest.TestCase):
    def test_puskesmas(self):
        self.assertEqual(cm.split_satker("DITJEN PRIMER | SEKRETARIAT DITJEN PRIMER | PUSKESMAS OKA KAB. FLORES TIMUR"),
                         ("PUSKESMAS OKA KAB. FLORES TIMUR", None, None))

    def test_regional_hospital_filed_under_a_kemenkes_hospital(self):
        self.assertEqual(cm.split_satker("DITJEN LANJUTAN | RUMAH SAKIT JIWA DR. SOEHARTO HEERDJAN JAKARTA | RS UMUM DAERAH DAYAKU RAJA"),
                         ("RS UMUM DAERAH DAYAKU RAJA", "RUMAH SAKIT JIWA DR. SOEHARTO HEERDJAN JAKARTA", None))

    def test_offices_inside_a_hospital_are_its_department(self):
        self.assertEqual(cm.split_satker("DITJEN LANJUTAN | RUMAH SAKIT MATA MAKASSAR | DIREKTORAT MEDIK DAN KEPERAWATAN | DEPARTEMEN MEDIK-RS MATA MAKASSAR"),
                         ("RUMAH SAKIT MATA MAKASSAR", None, "Departemen Medik"))
        place, via, dept = cm.split_satker("DITJEN LANJUTAN | SEKRETARIAT DITJEN LANJUTAN | RUMAH SAKIT UMUM PUSAT PEKANBARU | "
                                           "DIREKTORAT PERENCANAAN | INSTALASI RAWAT INAP - RUMAH SAKIT UMUM PUSAT PEKANBARU")
        self.assertEqual((place, via, dept), ("RUMAH SAKIT UMUM PUSAT PEKANBARU", None, "Instalasi Rawat Inap"))


class Places(unittest.TestCase):
    def test_kab_named_in_unit(self):
        self.assertEqual(cm.named_kab("PUSKESMAS OKA KAB. FLORES TIMUR", IDX), "5306")
        self.assertEqual(cm.named_kab("PUSKESMAS SIWALANKERTO KOTA SURABAYA", IDX), "3578")
        self.assertEqual(cm.named_kab("PUSKESMAS TEBET KOTA ADM. JAKARTA SELATAN", IDX), "3174")
        self.assertEqual(cm.named_kab("PUSKESMAS LEMITO KAB. PAHUWATO", IDX), "7504")  # CASN spelling
        self.assertEqual(cm.named_kab("PUSKESMAS BILALANG KOTA KOTAMOBAGU", IDX), "7174")
        self.assertIsNone(cm.named_kab("RS UMUM DAERAH CIAWI", IDX))

    def test_kota_and_kabupaten_stay_apart(self):
        self.assertEqual(cm.named_kab("RS UMUM DAERAH KOTA BOGOR", IDX), "3271")
        self.assertEqual(cm.named_kab("PUSKESMAS CIBUNGBULANG KAB. BOGOR", IDX), "3201")

    def test_puskesmas_found_by_kecamatan_or_desa(self):
        place = {"kec": {"cibadak": [(-6.89, 106.78), (-6.90, 106.79)]}, "names": {"cibadak": "Cibadak"},
                 "desa": {"siwalankerto": [(-7.34, 112.74, "Wonocolo")], "blang": [(5.0, 97.0, "A"), (5.01, 97.0, "B")]}}
        self.assertEqual(cm.locate_puskesmas("CIBADAK", place)[2:], ("kec", "Kec. Cibadak"))
        self.assertEqual(cm.locate_puskesmas("SIWALANKERTO", place)[2], "desa")
        self.assertEqual(cm.locate_puskesmas("CIBADAK II", place)[2], "kec")  # numbered puskesmas
        self.assertIsNone(cm.locate_puskesmas("BLANG GEULUMPANG", place))  # generic word, two kecamatan

    def test_title_case(self):
        self.assertEqual(cm.title("RS UMUM DAERAH DR. SOEBANDI JEMBER"), "RS Umum Daerah Dr. Soebandi Jember")
        self.assertEqual(cm.title("PUSKESMAS MARIUK/WANAJAYA"), "Puskesmas Mariuk/Wanajaya")
        self.assertEqual(cm.title("D-III KEPERAWATAN"), "D-III Keperawatan")


class HospitalMatching(unittest.TestCase):
    def test_exact_name_wins_a_tie(self):
        pool = [hosp("a", "RS Umum Daerah Salak", "1211"), hosp("b", "RS Umum Salak", "3271", owner="TNI AD")]
        h, how, _ = cm.match_hospital("RS UMUM DAERAH SALAK", pool, None, None)
        self.assertEqual((h["id"], how), ("a", "exact"))

    def test_city_in_name_is_ignored_when_sirs_leaves_it_out(self):
        pool = [hosp("k", "RS Umum Pusat Dr. Kariadi", "3374", "Kota Semarang", "Jawa Tengah", "Kemkes"),
                hosp("x", "RS Umum Bhayangkara Semarang", "3374", "Kota Semarang", "Jawa Tengah", "POLRI")]
        h, how, _ = cm.match_hospital("RUMAH SAKIT UMUM PUSAT DR. KARIADI SEMARANG", pool, None, None)
        self.assertEqual((h["id"], how), ("k", "auto"))

    def test_no_match_across_hospital_kinds(self):
        pool = [hosp("m", "RS Umum Daerah Kota Bandung", "3273", "Kota Bandung", "Jawa Barat", "Pemkot"),
                hosp("c", "RS Khusus Mata Cicendo", "3273", "Kota Bandung", "Jawa Barat", "Kemkes")]
        h, _, _ = cm.match_hospital("RUMAH SAKIT MATA CICENDO BANDUNG", pool, None, None)
        self.assertEqual(h["id"], "c")

    def test_ambiguous_name_is_left_for_review(self):
        pool = [hosp("p", "RS Umum Daerah Siti Fatimah Provinsi", "1671"), hosp("q", "RS Umum Daerah Siti Fatimah Kota", "7371")]
        self.assertIsNone(cm.match_hospital("RSUD SITI FATIMAH", pool, None, None)[0])


if __name__ == "__main__":
    unittest.main()

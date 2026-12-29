import json

from helpers import signer


def test_a_signed_value_comes_back_without_its_signature():
    assert signer.verify(signer.sign({"sanity": 5})) == {"sanity": 5}


def test_a_tuple_is_signed_like_the_list_the_browser_sends_back():
    signed = signer.sign({"devours": [("a" * 16, 1, "quick")]})
    assert signer.verify(json.loads(json.dumps(signed))) is not None


def test_data_that_cannot_be_signed_counts_as_edited():
    assert signer.verify({"signature": "0" * 64, "worlds": {1, 2}}) is None


def test_a_number_too_large_to_sign_counts_as_edited():
    assert signer.verify({"signature": "0" * 64, "sanity": 10 ** 400}) is None


def test_deeply_nested_data_counts_as_edited():
    nested = []
    for _ in range(5_000):
        nested = [nested]
    assert signer.verify({"signature": "0" * 64, "worlds": nested}) is None


def test_signatures_survive_the_browser_re_encoding_numbers():
    signed = signer.sign({"sanity": 5.0, "big": 1e16, "flag": True, "name": "x"})
    # JSON.stringify writes 5.0 as 5 and 1e16 as 10000000000000000.
    from_browser = json.loads(json.dumps(signed).replace("5.0", "5").replace("1e+16", "10000000000000000"))
    assert signer.verify(from_browser) is not None
    assert signer.verify({**from_browser, "sanity": 6}) is None
    assert signer.verify({"sanity": 5}) is None
